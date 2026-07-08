import { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage } from "electron";
import { spawn, ChildProcess } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_CHAT_SESSIONS_PER_TOPOLOGY,
  MAX_OPERATIONS_PER_TOPOLOGY,
  pruneByTopologyPath,
} from "./pruneStore";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..", "..", "..");

// Backend location contract:
//  - dev: <repo>/backend with backend/.venv from the Phase 1 setup
//  - packaged: <resources>/backend with the identical internal layout
//    (opennetops_backend/ package + .venv/). A future installer must copy
//    the backend tree, venv included, into resources/backend.
function backendDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "backend")
    : join(PROJECT_ROOT, "backend");
}

interface SidecarInfo {
  port: number;
  token: string;
}

let mainWindow: BrowserWindow | null = null;
let currentTopologyPath: string | null = null;

function isTopologyDoc(doc: unknown): doc is { name?: unknown; topology?: unknown } {
  return (
    typeof doc === "object" &&
    doc !== null &&
    typeof (doc as { topology?: unknown }).topology === "object" &&
    (doc as { topology?: unknown }).topology !== null
  );
}

function ensureOnopsExt(p: string): string {
  return p.toLowerCase().endsWith(".onops") ? p : `${p}.onops`;
}

function writeDoc(filePath: string, doc: unknown): void {
  if (!isTopologyDoc(doc)) throw new Error("Invalid topology document");
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2), "utf-8");
  renameSync(tmp, filePath);
}

let sidecarProcess: ChildProcess | null = null;
let sidecarReady: Promise<SidecarInfo> | null = null;
let quitting = false;
// True after the first successful announce; gates the sidecar:restarted
// broadcast so the initial startup (which the renderer learns about via
// sidecar:info) doesn't also fire a restart event.
let sidecarHasStartedOnce = false;
let respawnAttempts = 0;
let startupFailures = 0;
let respawnTimer: NodeJS.Timeout | null = null;

const MAX_STARTUP_FAILURES = 3;
const RESPAWN_BACKOFF_BASE_MS = 500;
const RESPAWN_BACKOFF_CAP_MS = 10_000;

function broadcast(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

/** Poll /healthz until the announced port is actually accepting connections
 *  (the sidecar prints its announce line before uvicorn starts listening). */
async function waitForSidecarListening(info: SidecarInfo): Promise<void> {
  for (let i = 0; i < 20; i++) {
    try {
      await fetch(`http://127.0.0.1:${info.port}/healthz`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  console.warn("[main] sidecar announced but never started listening");
}

function scheduleRespawn(): void {
  if (respawnTimer || quitting) return;
  const delay = Math.min(
    RESPAWN_BACKOFF_BASE_MS * 2 ** respawnAttempts,
    RESPAWN_BACKOFF_CAP_MS,
  );
  respawnAttempts++;
  console.log(`[main] respawning sidecar in ${delay}ms (attempt ${respawnAttempts})`);
  respawnTimer = setTimeout(() => {
    respawnTimer = null;
    if (quitting) return;
    startSidecar().catch((e) => console.error("[main] sidecar respawn failed:", e));
  }, delay);
}

function findPython(): string {
  // Prefer the backend venv (repo layout in dev, resources/backend packaged).
  const venvPython =
    process.platform === "win32"
      ? join(backendDir(), ".venv", "Scripts", "python.exe")
      : join(backendDir(), ".venv", "bin", "python");
  if (existsSync(venvPython)) return venvPython;
  // Fallback to PATH; user gets a helpful error if it's not netmiko-equipped.
  return process.platform === "win32" ? "python" : "python3";
}

function startSidecar(): Promise<SidecarInfo> {
  if (sidecarReady) return sidecarReady;
  sidecarReady = new Promise((resolveInfo, rejectInfo) => {
    const python = findPython();
    console.log(`[main] starting sidecar: ${python} -m opennetops_backend.main`);
    const child = spawn(python, ["-m", "opennetops_backend.main", "--port", "0"], {
      cwd: backendDir(),
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    sidecarProcess = child;

    let stdoutBuf = "";
    let resolved = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString();
      if (!resolved) {
        const nl = stdoutBuf.indexOf("\n");
        if (nl !== -1) {
          const firstLine = stdoutBuf.slice(0, nl).trim();
          try {
            const info = JSON.parse(firstLine) as SidecarInfo;
            resolved = true;
            respawnAttempts = 0;
            startupFailures = 0;
            console.log(`[main] sidecar ready on port ${info.port}`);
            resolveInfo(info);
            // The announce line is printed before uvicorn starts listening,
            // so wait until the port answers before re-arming state that main
            // owns (the sidecar starts with no key) and telling the renderer
            // about the new port/token. The restart broadcast is skipped on
            // the very first start, where the renderer gets the info via
            // sidecar:info instead.
            const isRestart = sidecarHasStartedOnce;
            sidecarHasStartedOnce = true;
            void (async () => {
              await waitForSidecarListening(info);
              await pushApiKeyToSidecar(info, readApiKey());
              if (isRestart) broadcast("sidecar:restarted", info);
            })();
          } catch (e) {
            // Not the announce line — fall through to logging
          }
        }
      }
      // Echo subsequent stdout for diagnostics.
      process.stdout.write(`[sidecar] ${chunk}`);
    });
    child.stderr?.on("data", (chunk) => process.stderr.write(`[sidecar] ${chunk}`));

    child.on("exit", (code, signal) => {
      console.log(`[main] sidecar exited (code=${code} signal=${signal})`);
      sidecarProcess = null;
      sidecarReady = null;
      if (!resolved) {
        rejectInfo(new Error(`sidecar exited before announcing (code=${code})`));
      }
      if (quitting) return;
      if (resolved) {
        // A healthy sidecar crashed: tell the renderer and respawn.
        broadcast("sidecar:down");
        scheduleRespawn();
      } else {
        // It never announced — likely a startup problem that won't fix
        // itself. Retry a few times, then surface the failure.
        startupFailures++;
        if (startupFailures >= MAX_STARTUP_FAILURES) {
          broadcast(
            "sidecar:failed",
            `sidecar exited before announcing (code=${code}) after ${startupFailures} attempts`,
          );
        } else {
          scheduleRespawn();
        }
      }
    });
    child.on("error", (err) => {
      // Spawn-level failure (e.g. python binary missing): "exit" never fires,
      // so reset state here. Not retried — a missing interpreter won't appear
      // on its own.
      sidecarProcess = null;
      sidecarReady = null;
      if (!resolved) rejectInfo(err);
      if (!quitting) broadcast("sidecar:failed", `failed to start sidecar: ${err.message}`);
    });
  });
  return sidecarReady;
}

function stopSidecar(): void {
  if (sidecarProcess && !sidecarProcess.killed) {
    console.log("[main] stopping sidecar");
    sidecarProcess.kill();
    sidecarProcess = null;
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#161618",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#202023", // matches .toolbar background so the row is one color
      symbolColor: "#d9d9dd", // matches toolbar text color
      // 2px shorter than the 40px .toolbar so the overlay's bottom edge clears
      // the divider below the title row (otherwise it clips/faints the line).
      height: 38,
    },
    webPreferences: {
      preload: join(__dirname, "..", "preload", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // ELECTRON_RENDERER_URL is set only by electron-vite dev; it must never
  // leak into a packaged environment (which loads via file://).
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(join(__dirname, "..", "renderer", "index.html"));
  }
}

// ---------------- IPC ----------------

ipcMain.handle("sidecar:info", async (): Promise<SidecarInfo> => {
  return await startSidecar();
});

ipcMain.handle("dialog:openTopology", async (): Promise<{ path: string; contents: string } | null> => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Open topology file",
    filters: [
      { name: "OpenNetOps topology", extensions: ["onops"] },
      { name: "GNS3 project", extensions: ["gns3"] },
      { name: "All files", extensions: ["*"] },
    ],
    properties: ["openFile"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const path = result.filePaths[0];
  const contents = readFileSync(path, "utf-8");
  // Only adopt the opened path for native .onops files. Anything else (e.g. an
  // imported .gns3 project) is import-only: leaving currentTopologyPath null
  // forces the next Save through the Save-As dialog so we never overwrite the
  // source file with OpenNetOps JSON.
  currentTopologyPath = path.toLowerCase().endsWith(".onops") ? path : null;
  // Broadcast so the renderer can switch chat sessions (and any future
  // listeners) without depending on the call-site invoking this handler.
  mainWindow.webContents.send("topology:opened", path);
  return { path, contents };
});

ipcMain.handle(
  "topology:save",
  async (_e, doc: unknown, defaultName?: string): Promise<string | null> => {
    if (!currentTopologyPath) {
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: "Save topology",
        defaultPath: ensureOnopsExt(defaultName ?? "Untitled.onops"),
        filters: [
          { name: "OpenNetOps topology", extensions: ["onops"] },
          { name: "All files", extensions: ["*"] },
        ],
      });
      if (result.canceled || !result.filePath) return null;
      currentTopologyPath = ensureOnopsExt(result.filePath);
    }
    writeDoc(currentTopologyPath, doc);
    return currentTopologyPath;
  },
);

ipcMain.handle(
  "topology:saveAs",
  async (_e, doc: unknown, defaultName?: string): Promise<string | null> => {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "Save topology as",
      defaultPath: ensureOnopsExt(defaultName ?? "Untitled.onops"),
      filters: [
        { name: "OpenNetOps topology", extensions: ["onops"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (result.canceled || !result.filePath) return null;
    currentTopologyPath = ensureOnopsExt(result.filePath);
    writeDoc(currentTopologyPath, doc);
    return currentTopologyPath;
  },
);

ipcMain.on("topology:reset", () => {
  currentTopologyPath = null;
});

// ---------------- chats: persisted agent sessions ----------------
//
// Sessions are stored in a single JSON file under userData. The renderer owns
// session lifecycle (create, rename, delete, switch); main is the durable
// store. Writes are atomic (tmp file + rename) so a crash mid-write won't
// corrupt the file. Retention is capped per topology (newest
// MAX_CHAT_SESSIONS_PER_TOPOLOGY by updatedAt; oldest evicted on save/list).
// The renderer may briefly hold evicted records in memory until next launch;
// deleting an already-evicted id is a harmless no-op.

interface ChatSessionRecord {
  id: string;
  title: string;
  topologyPath: string | null;
  createdAt: number;
  updatedAt: number;
  messages: unknown[];
  titleGenerated?: boolean;
}

interface ChatStoreFile {
  sessions: ChatSessionRecord[];
}

function chatsFilePath(): string {
  return join(app.getPath("userData"), "chats.json");
}

function readChatStore(): ChatStoreFile {
  const p = chatsFilePath();
  if (!existsSync(p)) return { sessions: [] };
  try {
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as ChatStoreFile).sessions)
    ) {
      return parsed as ChatStoreFile;
    }
  } catch (e) {
    console.warn("[main] failed to parse chats.json; starting empty:", e);
  }
  return { sessions: [] };
}

function writeChatStore(store: ChatStoreFile): void {
  const p = chatsFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), "utf-8");
  renameSync(tmp, p);
}

function isChatSession(v: unknown): v is ChatSessionRecord {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.id === "string" &&
    typeof s.title === "string" &&
    (s.topologyPath === null || typeof s.topologyPath === "string") &&
    typeof s.createdAt === "number" &&
    typeof s.updatedAt === "number" &&
    Array.isArray(s.messages) &&
    (s.titleGenerated === undefined || typeof s.titleGenerated === "boolean")
  );
}

function pruneChatSessions(sessions: ChatSessionRecord[]) {
  return pruneByTopologyPath(
    sessions,
    (s) => s.topologyPath,
    (s) => s.updatedAt,
    MAX_CHAT_SESSIONS_PER_TOPOLOGY,
  );
}

ipcMain.handle("chats:list", async (): Promise<ChatSessionRecord[]> => {
  const store = readChatStore();
  const pruned = pruneChatSessions(store.sessions);
  // One-time cleanup of legacy oversized files at hydration.
  if (pruned.changed) writeChatStore({ sessions: pruned.items });
  return pruned.items;
});

ipcMain.handle("chats:save", async (_e, session: unknown): Promise<void> => {
  if (!isChatSession(session)) throw new Error("Invalid chat session payload");
  const store = readChatStore();
  const idx = store.sessions.findIndex((s) => s.id === session.id);
  if (idx === -1) store.sessions.push(session);
  else store.sessions[idx] = session;
  writeChatStore({ sessions: pruneChatSessions(store.sessions).items });
});

ipcMain.handle("chats:delete", async (_e, id: unknown): Promise<void> => {
  if (typeof id !== "string") throw new Error("chats:delete requires a string id");
  const store = readChatStore();
  const next = store.sessions.filter((s) => s.id !== id);
  if (next.length !== store.sessions.length) writeChatStore({ sessions: next });
});

ipcMain.handle(
  "chats:rebindPath",
  async (_e, oldPath: unknown, newPath: unknown): Promise<void> => {
    if (oldPath !== null && typeof oldPath !== "string") {
      throw new Error("chats:rebindPath oldPath must be string or null");
    }
    if (typeof newPath !== "string") {
      throw new Error("chats:rebindPath newPath must be a string");
    }
    const store = readChatStore();
    let changed = false;
    for (const s of store.sessions) {
      if (s.topologyPath === oldPath) {
        s.topologyPath = newPath;
        s.updatedAt = Date.now();
        changed = true;
      }
    }
    // Rebinding can merge one group into another and push it over the cap.
    if (changed) writeChatStore({ sessions: pruneChatSessions(store.sessions).items });
  },
);

// ---------------- operations: persisted device-command audit log ----------------
//
// Each run_commands / quick-action execution is recorded as one OperationRecord
// in a single JSON file under userData, keyed by topology path (same scheme as
// chats). Writes are atomic (tmp file + rename). The renderer owns lifecycle;
// main is the durable store. Retention is capped per topology (newest
// MAX_OPERATIONS_PER_TOPOLOGY by startedAt; oldest evicted on save/list).

interface OperationRecord {
  id: string;
  topologyPath: string | null;
  startedAt: number;
  durationMs: number;
  source: "agent" | "quick_action";
  request: string;
  approval: "approved" | "rejected" | "not_required";
  devices: string[];
  status: "ok" | "partial" | "failed" | "rejected";
  batches: unknown[] | null;
  error?: string;
}

interface OperationStoreFile {
  operations: OperationRecord[];
}

function operationsFilePath(): string {
  return join(app.getPath("userData"), "operations.json");
}

function readOperationStore(): OperationStoreFile {
  const p = operationsFilePath();
  if (!existsSync(p)) return { operations: [] };
  try {
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as OperationStoreFile).operations)
    ) {
      return parsed as OperationStoreFile;
    }
  } catch (e) {
    console.warn("[main] failed to parse operations.json; starting empty:", e);
  }
  return { operations: [] };
}

function writeOperationStore(store: OperationStoreFile): void {
  const p = operationsFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), "utf-8");
  renameSync(tmp, p);
}

function isOperationRecord(v: unknown): v is OperationRecord {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    (o.topologyPath === null || typeof o.topologyPath === "string") &&
    typeof o.startedAt === "number" &&
    typeof o.durationMs === "number" &&
    (o.source === "agent" || o.source === "quick_action") &&
    typeof o.request === "string" &&
    (o.approval === "approved" ||
      o.approval === "rejected" ||
      o.approval === "not_required") &&
    Array.isArray(o.devices) &&
    (o.status === "ok" ||
      o.status === "partial" ||
      o.status === "failed" ||
      o.status === "rejected") &&
    (o.batches === null || Array.isArray(o.batches)) &&
    (o.error === undefined || typeof o.error === "string")
  );
}

function pruneOperations(operations: OperationRecord[]) {
  return pruneByTopologyPath(
    operations,
    (o) => o.topologyPath,
    (o) => o.startedAt,
    MAX_OPERATIONS_PER_TOPOLOGY,
  );
}

ipcMain.handle("operations:list", async (): Promise<OperationRecord[]> => {
  const store = readOperationStore();
  const pruned = pruneOperations(store.operations);
  // One-time cleanup of legacy oversized files at hydration.
  if (pruned.changed) writeOperationStore({ operations: pruned.items });
  return pruned.items;
});

ipcMain.handle("operations:save", async (_e, record: unknown): Promise<void> => {
  if (!isOperationRecord(record)) throw new Error("Invalid operation payload");
  const store = readOperationStore();
  const idx = store.operations.findIndex((o) => o.id === record.id);
  if (idx === -1) store.operations.push(record);
  else store.operations[idx] = record;
  writeOperationStore({ operations: pruneOperations(store.operations).items });
});

ipcMain.handle("operations:delete", async (_e, id: unknown): Promise<void> => {
  if (typeof id !== "string") throw new Error("operations:delete requires a string id");
  const store = readOperationStore();
  const next = store.operations.filter((o) => o.id !== id);
  if (next.length !== store.operations.length) writeOperationStore({ operations: next });
});

ipcMain.handle(
  "operations:rebindPath",
  async (_e, oldPath: unknown, newPath: unknown): Promise<void> => {
    if (oldPath !== null && typeof oldPath !== "string") {
      throw new Error("operations:rebindPath oldPath must be string or null");
    }
    if (typeof newPath !== "string") {
      throw new Error("operations:rebindPath newPath must be a string");
    }
    const store = readOperationStore();
    let changed = false;
    for (const o of store.operations) {
      if (o.topologyPath === oldPath) {
        o.topologyPath = newPath;
        changed = true;
      }
    }
    // Rebinding can merge one group into another and push it over the cap.
    if (changed) writeOperationStore({ operations: pruneOperations(store.operations).items });
  },
);

// ---------------- settings: app-wide preferences ----------------
//
// Non-secret preferences (currently just LLM model selection) live in a single
// JSON file under userData, separate from the encrypted credential store. Same
// atomic-write + tolerant-read approach as chats.json.

type ThinkingLevel = "off" | "low" | "medium" | "high";
const THINKING_LEVELS: ThinkingLevel[] = ["off", "low", "medium", "high"];

interface ModelOptionRecord {
  id: string;
  name: string;
  builtin: boolean;
  reasoning: boolean;
}

interface SettingsFile {
  selectedModelId: string;
  customModels: ModelOptionRecord[];
  thinkingLevel: ThinkingLevel;
}

const DEFAULT_MODEL_ID = "openai/gpt-5.4-mini";

function settingsFilePath(): string {
  return join(app.getPath("userData"), "settings.json");
}

function isModelOption(v: unknown): v is ModelOptionRecord {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    typeof m.name === "string" &&
    typeof m.builtin === "boolean" &&
    typeof m.reasoning === "boolean"
  );
}

function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === "string" && (THINKING_LEVELS as string[]).includes(v);
}

function readSettings(): SettingsFile {
  const fallback: SettingsFile = {
    selectedModelId: DEFAULT_MODEL_ID,
    customModels: [],
    thinkingLevel: "off",
  };
  const p = settingsFilePath();
  if (!existsSync(p)) return fallback;
  try {
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as unknown;
    if (parsed && typeof parsed === "object") {
      const s = parsed as Record<string, unknown>;
      return {
        selectedModelId:
          typeof s.selectedModelId === "string" ? s.selectedModelId : DEFAULT_MODEL_ID,
        customModels: Array.isArray(s.customModels)
          ? s.customModels.filter(isModelOption)
          : [],
        thinkingLevel: isThinkingLevel(s.thinkingLevel) ? s.thinkingLevel : "off",
      };
    }
  } catch (e) {
    console.warn("[main] failed to parse settings.json; using defaults:", e);
  }
  return fallback;
}

function writeSettings(settings: SettingsFile): void {
  const p = settingsFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf-8");
  renameSync(tmp, p);
}

ipcMain.handle("settings:get", async (): Promise<SettingsFile> => {
  return readSettings();
});

ipcMain.handle("settings:setSelectedModel", async (_e, id: unknown): Promise<void> => {
  if (typeof id !== "string") throw new Error("settings:setSelectedModel requires a string id");
  const settings = readSettings();
  settings.selectedModelId = id;
  writeSettings(settings);
});

ipcMain.handle("settings:setCustomModels", async (_e, models: unknown): Promise<void> => {
  if (!Array.isArray(models) || !models.every(isModelOption)) {
    throw new Error("settings:setCustomModels requires an array of {id,name,builtin,reasoning}");
  }
  const settings = readSettings();
  settings.customModels = models;
  writeSettings(settings);
});

ipcMain.handle("settings:setThinkingLevel", async (_e, level: unknown): Promise<void> => {
  if (!isThinkingLevel(level)) {
    throw new Error("settings:setThinkingLevel requires one of off|low|medium|high");
  }
  const settings = readSettings();
  settings.thinkingLevel = level;
  writeSettings(settings);
});

// ---------------- OpenRouter API key: encrypted secret + sidecar push ----------------
//
// The key is a secret, so it lives in its own file (encrypted via the OS keyring
// through Electron safeStorage), separate from non-secret settings.json. The
// renderer never reads it back — it only sets/clears it and queries whether one
// exists. On change (and at startup) we push the plaintext key to the running
// sidecar over the authenticated loopback so it can proxy to OpenRouter.

function apiKeyFilePath(): string {
  return join(app.getPath("userData"), "openrouter.key.enc");
}

function readApiKey(): string | null {
  const p = apiKeyFilePath();
  if (!existsSync(p)) return null;
  if (!safeStorage.isEncryptionAvailable()) return null;
  try {
    const buf = Buffer.from(readFileSync(p, "utf-8"), "base64");
    const key = safeStorage.decryptString(buf).trim();
    return key || null;
  } catch (e) {
    console.warn("[main] failed to read openrouter.key.enc:", e);
    return null;
  }
}

function writeApiKey(key: string): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("OS encryption is unavailable; cannot securely store the API key");
  }
  const encrypted = safeStorage.encryptString(key).toString("base64");
  const p = apiKeyFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, encrypted, "utf-8");
  renameSync(tmp, p);
}

function clearApiKey(): void {
  const p = apiKeyFilePath();
  if (existsSync(p)) rmSync(p);
}

async function pushApiKeyToSidecar(info: SidecarInfo, key: string | null): Promise<void> {
  // The sidecar announces its port on stdout *before* uvicorn starts
  // listening, so the first attempt can race a fresh (re)start. Retry
  // connection-level failures briefly; HTTP errors are not retried.
  const attempts = 5;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${info.port}/config/openrouter-key`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${info.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key }),
      });
      if (!res.ok) {
        console.warn(`[main] pushApiKeyToSidecar HTTP ${res.status}`);
      }
      return;
    } catch (e) {
      if (i === attempts - 1) {
        console.warn("[main] pushApiKeyToSidecar failed:", e);
        return;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

/** Push the key to the sidecar, starting it if needed. Used by the set/clear
 *  IPC handlers; the announce path in startSidecar() pushes directly. */
async function pushApiKeyWhenReady(key: string | null): Promise<void> {
  let info: SidecarInfo;
  try {
    info = await startSidecar();
  } catch (e) {
    console.warn("[main] cannot push API key — sidecar not running:", e);
    return;
  }
  await pushApiKeyToSidecar(info, key);
}

ipcMain.handle("settings:getApiKeyStatus", async (): Promise<{ hasKey: boolean }> => {
  return { hasKey: readApiKey() !== null };
});

ipcMain.handle("settings:setApiKey", async (_e, key: unknown): Promise<void> => {
  if (typeof key !== "string" || !key.trim()) {
    throw new Error("settings:setApiKey requires a non-empty string");
  }
  const trimmed = key.trim();
  writeApiKey(trimmed);
  await pushApiKeyWhenReady(trimmed);
});

ipcMain.handle("settings:clearApiKey", async (): Promise<void> => {
  clearApiKey();
  await pushApiKeyWhenReady(null);
});

// ---------------- models: reasoning-capability probe ----------------
//
// The renderer can't reach openrouter.ai directly (and shouldn't hold the key),
// so the main process probes the public model catalog to tell whether a custom
// model id supports reasoning. The catalog is cached briefly to avoid hammering
// the endpoint while the user types/adds models.

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const MODELS_CACHE_TTL_MS = 10 * 60 * 1000;
let modelsCache: { fetchedAt: number; reasoningById: Map<string, boolean> } | null = null;

async function getReasoningCatalog(): Promise<Map<string, boolean>> {
  if (modelsCache && Date.now() - modelsCache.fetchedAt < MODELS_CACHE_TTL_MS) {
    return modelsCache.reasoningById;
  }
  const res = await fetch(OPENROUTER_MODELS_URL);
  if (!res.ok) throw new Error(`OpenRouter catalog HTTP ${res.status}`);
  const json = (await res.json()) as { data?: Array<{ id?: unknown; supported_parameters?: unknown }> };
  const map = new Map<string, boolean>();
  for (const m of json.data ?? []) {
    if (typeof m.id !== "string") continue;
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    map.set(m.id, params.includes("reasoning"));
  }
  modelsCache = { fetchedAt: Date.now(), reasoningById: map };
  return map;
}

ipcMain.handle("models:supportsReasoning", async (_e, id: unknown): Promise<boolean | null> => {
  if (typeof id !== "string" || !id.trim()) return null;
  try {
    const catalog = await getReasoningCatalog();
    const hit = catalog.get(id.trim());
    return hit === undefined ? null : hit;
  } catch (e) {
    console.warn("[main] models:supportsReasoning failed:", e);
    return null;
  }
});

ipcMain.handle("dialog:credPath", async (): Promise<string | null> => {
  if (!mainWindow) return null;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Select / create credential file",
    defaultPath: "creds.enc",
    filters: [{ name: "Encrypted credentials", extensions: ["enc"] }],
  });
  return result.canceled ? null : result.filePath ?? null;
});

// ---------------- lifecycle ----------------

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  // Kick the sidecar off early so it's warm by the time the renderer asks.
  // The announce path pushes the stored OpenRouter key on every (re)start.
  startSidecar().catch((e) => console.error("[main] sidecar start failed:", e));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  if (respawnTimer) {
    clearTimeout(respawnTimer);
    respawnTimer = null;
  }
  stopSidecar();
});

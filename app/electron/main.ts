import { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, shell } from "electron";
import { spawn, ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_CHAT_SESSIONS_PER_TOPOLOGY,
  MAX_OPERATIONS_PER_TOPOLOGY,
  pruneByTopologyPath,
} from "./pruneStore";
import {
  collectImageRefs,
  dehydrateMessages,
  inflateMessages,
  refForImage,
} from "./chatImages";
import { appendLog, initLogFile } from "./logFile";
import { isCatalogModel, parseCatalog, type CatalogModel } from "./modelCatalog";
import { claudeCatalog, registerClaudeIpc, stopAllClaudeSessions } from "./claudeHarness";
import { codexCatalog, registerCodexIpc, stopAllCodexSessions } from "./codexHarness";
import { antigravityCatalog, registerAntigravityIpc, stopAllAntigravitySessions } from "./antigravityHarness";
import {
  ANTIGRAVITY_DEFAULTS,
  CLAUDE_DEFAULTS,
  CODEX_DEFAULTS,
  isThinkingLevel,
  normalizeSettings,
  THINKING_LEVELS,
  parseModelOption,
  parseModelOptions,
  type SettingsFile,
} from "./modelSettings";
import { isOperationRecord, type OperationRecord } from "./operationRecord";
import { ApprovedTopologyPaths, isNetworkPath, isOnopsPath } from "./topologyPaths";
import { normalizeGns3Url, sameGns3Server } from "./gns3Url";
import { gns3PasswordAfterConnect } from "./gns3Profile";
import { EncryptedSecretFile, SecretUnavailableError } from "./secretFile";

// Not named __dirname: electron-vite injects its own __dirname shim into the
// ESM main bundle, and a second declaration is a SyntaxError at startup.
const MAIN_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(MAIN_DIR, "..", "..", "..");

/** Agent harnesses: Claude Code through the Claude Agent SDK, Codex through
 *  `codex app-server`, Antigravity through `agy acp`, or pi-agent-core over
 *  OpenRouter. Each chat thread is bound to one when it's
 *  created (ChatSessionRecord.harness); this module only keeps the default
 *  for new threads and per-harness model settings. */
type Harness = "claude" | "codex" | "antigravity" | "pi";

function isHarness(v: unknown): v is Harness {
  return v === "claude" || v === "codex" || v === "antigravity" || v === "pi";
}

const LOGS_DIR = join(app.getPath("userData"), "logs");
initLogFile(LOGS_DIR);
console.log(
  `[main] OpenNetOps ${app.getVersion()} starting (packaged=${app.isPackaged}, userData=${app.getPath("userData")})`,
);

// Backend location contract:
//  - dev: <repo>/backend, run as `python -m opennetops_backend.main` with the
//    backend/.venv interpreter
//  - packaged: <resources>/backend holds the PyInstaller one-folder build
//    (backend/packaging/), run directly as opennetops-backend(.exe)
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
// .onops paths main itself handed to the renderer (open/save dialogs) or that
// were already persisted in chats.json / operations.json. The renderer may
// only name one of these back (topology:openPath, chats/operations bindings).
const approvedTopologyPaths = new ApprovedTopologyPaths();

function approveTopologyPath(p: string | null): void {
  approvedTopologyPaths.add(p);
}

function assertApprovedBinding(channel: string, p: string | null): void {
  if (!approvedTopologyPaths.allowsBinding(p)) {
    throw new Error(`${channel}: topologyPath is not an opened or saved topology`);
  }
}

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
// A sidecar that dies this soon after announcing is treated like one that
// never started, so a crash-on-first-request loop eventually gives up
// instead of respawning forever.
const STABLE_UPTIME_MS = 30_000;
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

// Bundled read-only resources (the example topology). Packaged builds get them
// via electron-builder's extraResources.
function resourceDir(name: string): string {
  return app.isPackaged ? join(process.resourcesPath, name) : join(PROJECT_ROOT, name);
}

function sidecarCommand(): { command: string; args: string[] } {
  const args = ["--port", "0"];
  if (app.isPackaged) {
    const exe = process.platform === "win32" ? "opennetops-backend.exe" : "opennetops-backend";
    return { command: join(backendDir(), exe), args };
  }
  return { command: findPython(), args: ["-m", "opennetops_backend.main", ...args] };
}

function findPython(): string {
  // Prefer the dev venv.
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
    const { command, args } = sidecarCommand();
    console.log(`[main] starting sidecar: ${command} ${args.join(" ")}`);
    const child = spawn(command, args, {
      cwd: backendDir(),
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      // The frozen sidecar is a console exe; don't flash a window for it.
      windowsHide: true,
    });
    sidecarProcess = child;

    // Buffered only until the announce line arrives; after that stdout is
    // just echoed (uvicorn logs every request there, so keeping it would
    // grow without bound).
    let stdoutBuf = "";
    let resolved = false;
    let announcedAt = 0;
    const echoStdout = (text: string) => {
      if (!text) return;
      process.stdout.write(`[sidecar] ${text}`);
      appendLog(`[sidecar] ${text}`);
    };
    const parseAnnounce = (line: string): SidecarInfo | null => {
      try {
        const v = JSON.parse(line) as Partial<SidecarInfo>;
        return v && typeof v.port === "number" && typeof v.token === "string"
          ? (v as SidecarInfo)
          : null;
      } catch {
        return null;
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      if (resolved) {
        echoStdout(text);
        return;
      }
      stdoutBuf += text;
      // Scan complete lines for the announce; anything before it (a stray
      // print, a library banner) is echoed and dropped.
      let nl: number;
      while (!resolved && (nl = stdoutBuf.indexOf("\n")) !== -1) {
        const line = stdoutBuf.slice(0, nl + 1);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        const info = parseAnnounce(line.trim());
        if (!info) {
          echoStdout(line);
          continue;
        }
        // The announce line carries the session's bearer token: it is never
        // echoed to the console or main.log.
        resolved = true;
        announcedAt = Date.now();
        respawnAttempts = 0;
        console.log(`[main] sidecar announced on port ${info.port}`);
        // The announce line is printed before uvicorn starts listening,
        // so wait until the port answers and re-arm state that main owns
        // (the sidecar starts with no key) before anyone gets the info —
        // sidecar:info / gns3:connect callers on the first start, and the
        // sidecar:restarted broadcast on a respawn. The restart broadcast
        // is skipped on the very first start, where the renderer gets the
        // info via sidecar:info instead.
        const isRestart = sidecarHasStartedOnce;
        sidecarHasStartedOnce = true;
        void (async () => {
          await waitForSidecarListening(info);
          await pushApiKeyToSidecar(info, await readApiKey());
          // Died while we waited: the exit handler already rejected.
          if (sidecarProcess !== child) return;
          console.log(`[main] sidecar ready on port ${info.port}`);
          resolveInfo(info);
          if (isRestart) broadcast("sidecar:restarted", info);
        })();
      }
      if (resolved) {
        echoStdout(stdoutBuf);
        stdoutBuf = "";
      } else if (stdoutBuf.length > 64 * 1024) {
        // A partial line this long isn't the announce; don't hoard it.
        echoStdout(stdoutBuf);
        stdoutBuf = "";
      }
    });
    child.stderr?.on("data", (chunk) => {
      process.stderr.write(`[sidecar] ${chunk}`);
      appendLog(`[sidecar] ${chunk}`);
    });

    child.on("exit", (code, signal) => {
      console.log(`[main] sidecar exited (code=${code} signal=${signal})`);
      sidecarProcess = null;
      sidecarReady = null;
      // A no-op if startup already resolved; otherwise this also covers a
      // sidecar that announced but died before it was listening.
      rejectInfo(
        new Error(
          resolved
            ? `sidecar exited during startup (code=${code})`
            : `sidecar exited before announcing (code=${code})`,
        ),
      );
      if (quitting) return;
      if (resolved && Date.now() - announcedAt >= STABLE_UPTIME_MS) {
        // A healthy sidecar crashed: tell the renderer and respawn.
        startupFailures = 0;
        broadcast("sidecar:down");
        scheduleRespawn();
      } else {
        // It never announced, or died right after — likely a startup problem
        // that won't fix itself. Retry a few times, then surface the failure.
        if (resolved) broadcast("sidecar:down");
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
      rejectInfo(err);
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
    backgroundColor: "#0f0f11",
    // Packaged builds take the icon from the exe; this covers dev.
    icon: app.isPackaged ? undefined : join(PROJECT_ROOT, "app", "build", "icon.png"),
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#161618", // matches .toolbar background (--surface) so the row is one color
      symbolColor: "#a1a1aa", // matches toolbar icon color (--text-dim)
      // 2px shorter than the 40px .toolbar so the overlay's bottom edge clears
      // the divider below the title row (otherwise it clips/faints the line).
      height: 38,
    },
    webPreferences: {
      preload: join(MAIN_DIR, "..", "preload", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Links opened from the UI (target="_blank") go to the system browser,
  // never a new app window. (Replaces the deny-all handler that
  // web-contents-created installs, for this window only.)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // ELECTRON_RENDERER_URL is set only by electron-vite dev. A packaged build
  // ignores it: honouring it would load an arbitrary URL with the full
  // preload API (and DevTools) attached.
  const devUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(join(MAIN_DIR, "..", "renderer", "index.html"));
  }

  // The renderer reports whether the open topology has unsaved changes
  // (topology:setDirty). Asking here with a native dialog, rather than
  // round-tripping to the renderer, means a hung renderer can't make the
  // window impossible to close.
  mainWindow.on("close", (e) => {
    if (!documentDirty || !mainWindow) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "warning",
      buttons: ["Discard changes", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "This topology has unsaved changes.",
      detail: "Close without saving them?",
    });
    if (choice === 1) e.preventDefault();
    else documentDirty = false;
  });
}

let documentDirty = false;
ipcMain.on("topology:setDirty", (_e, dirty: unknown) => {
  documentDirty = dirty === true;
});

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
  approveTopologyPath(currentTopologyPath);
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
    approveTopologyPath(currentTopologyPath);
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
    approveTopologyPath(currentTopologyPath);
    return currentTopologyPath;
  },
);

ipcMain.on("topology:reset", () => {
  currentTopologyPath = null;
});

// The bundled example is opened as an unsaved project: its packaged location is
// read-only, so Save must go through Save As.
ipcMain.handle("topology:openExample", async (): Promise<{ path: string; contents: string }> => {
  const path = join(resourceDir("samples"), "Setup.onops");
  const contents = readFileSync(path, "utf-8");
  currentTopologyPath = null;
  return { path, contents };
});

// Opening a thread from the inbox that belongs to another topology loads that
// file directly. Only .onops files are accepted: chats are only ever bound to
// native files, and this must not become a generic file-read channel.
ipcMain.handle(
  "topology:openPath",
  async (_e, path: unknown): Promise<{ path: string; contents: string }> => {
    if (!isOnopsPath(path)) {
      throw new Error("topology:openPath requires an .onops path");
    }
    // UNC paths (\\host\share) would make Windows authenticate to that host.
    if (isNetworkPath(path)) {
      throw new Error("topology:openPath does not open network paths");
    }
    // Only a file main opened/saved itself or that a persisted thread was
    // bound to at startup — the inbox is the sole caller, so anything else is
    // not a request the UI could have made. (chats:save can't add to this
    // set: it only accepts already-approved paths.)
    if (!approvedTopologyPaths.has(path)) {
      throw new Error("topology:openPath: not a thread's topology");
    }
    const contents = readFileSync(path, "utf-8");
    currentTopologyPath = path;
    return { path, contents };
  },
);

// ---------------- app info / diagnostics ----------------

ipcMain.handle("app:info", async (): Promise<{ version: string; logsDir: string }> => {
  return { version: app.getVersion(), logsDir: LOGS_DIR };
});

ipcMain.handle("app:openLogs", async (): Promise<void> => {
  const error = await shell.openPath(LOGS_DIR);
  if (error) console.error(`[main] failed to open logs folder: ${error}`);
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
//
// Attached images are stored beside chats.json as content-addressed files
// (see chatImages.ts): save swaps their data for refs, list swaps it back.
// The renderer always sends images inline, so a save re-creates any file the
// startup GC removed.

interface ChatSessionRecord {
  id: string;
  title: string;
  topologyPath: string | null;
  createdAt: number;
  updatedAt: number;
  messages: unknown[];
  titleGenerated?: boolean;
  harness?: Harness;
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
    (s.titleGenerated === undefined || typeof s.titleGenerated === "boolean") &&
    (s.carriedUsage === undefined || isUsageTotals(s.carriedUsage)) &&
    (s.status === undefined || s.status === "open" || s.status === "settled") &&
    (s.settledAt === undefined || typeof s.settledAt === "number") &&
    (s.harness === undefined || isHarness(s.harness))
  );
}

function isUsageTotals(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const u = v as Record<string, unknown>;
  return typeof u.input === "number" && typeof u.output === "number" && typeof u.cost === "number";
}

function pruneChatSessions(sessions: ChatSessionRecord[]) {
  return pruneByTopologyPath(
    sessions,
    (s) => s.topologyPath,
    (s) => s.updatedAt,
    MAX_CHAT_SESSIONS_PER_TOPOLOGY,
  );
}

function chatImagesDir(): string {
  return join(app.getPath("userData"), "chat-images");
}

/** Write an image (base64) to the image store if it isn't there yet and
 *  return its ref. */
function putChatImage(data: string, mimeType: string): string {
  const bytes = Buffer.from(data, "base64");
  const ref = refForImage(bytes, mimeType);
  const p = join(chatImagesDir(), ref);
  if (!existsSync(p)) {
    mkdirSync(chatImagesDir(), { recursive: true });
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, p);
  }
  return ref;
}

/** Base64 data for a ref, or null if the file is gone or unreadable. Refs
 *  are validated by inflateMessages before they get here. */
function getChatImage(ref: string): string | null {
  const p = join(chatImagesDir(), ref);
  try {
    return existsSync(p) ? readFileSync(p).toString("base64") : null;
  } catch (e) {
    console.warn(`[main] failed to read chat image ${ref}:`, e);
    return null;
  }
}

/** Delete image files no stored session references (deleted or evicted
 *  chats, and stray .tmp files). */
function gcChatImages(keep: Set<string>): void {
  const dir = chatImagesDir();
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (keep.has(name)) continue;
    try {
      rmSync(join(dir, name));
    } catch (e) {
      console.warn(`[main] failed to remove orphaned chat image ${name}:`, e);
    }
  }
}

ipcMain.handle("chats:list", async (): Promise<ChatSessionRecord[]> => {
  const store = readChatStore();
  const pruned = pruneChatSessions(store.sessions);
  // One-time cleanup of legacy oversized files at hydration.
  if (pruned.changed) writeChatStore({ sessions: pruned.items });
  // The renderer lists once, at startup, so this is where orphaned images
  // are collected.
  gcChatImages(collectImageRefs(pruned.items));
  return pruned.items.map((s) => ({
    ...s,
    messages: inflateMessages(s.messages, getChatImage),
  }));
});

ipcMain.handle("chats:save", async (_e, session: unknown): Promise<void> => {
  if (!isChatSession(session)) throw new Error("Invalid chat session payload");
  assertApprovedBinding("chats:save", session.topologyPath);
  const stored = { ...session, messages: dehydrateMessages(session.messages, putChatImage) };
  const store = readChatStore();
  const idx = store.sessions.findIndex((s) => s.id === stored.id);
  if (idx === -1) store.sessions.push(stored);
  else store.sessions[idx] = stored;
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
    assertApprovedBinding("chats:rebindPath", newPath);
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
  assertApprovedBinding("operations:save", record.topologyPath);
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
    assertApprovedBinding("operations:rebindPath", newPath);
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
// atomic-write + tolerant-read approach as chats.json. Validation and the
// migration from the old premade/custom shape live in modelSettings.ts.

// Each harness keeps its own model picks: OpenRouter ids and Claude Code
// aliases don't mean anything to the other one. Calls that don't name a
// harness (older renderers) get the pi/OpenRouter file, as before.
function settingsFilePath(harness: Harness): string {
  const file = harness === "pi" ? "settings.json" : `settings-${harness}.json`;
  return join(app.getPath("userData"), file);
}

function harnessArg(v: unknown): Harness {
  return isHarness(v) ? v : "pi";
}

function readSettings(harness: Harness): SettingsFile {
  const p = settingsFilePath(harness);
  const defaults =
    harness === "claude"
      ? CLAUDE_DEFAULTS
      : harness === "codex"
        ? CODEX_DEFAULTS
        : harness === "antigravity"
          ? ANTIGRAVITY_DEFAULTS
          : undefined;
  if (!existsSync(p)) return normalizeSettings(null, defaults);
  try {
    return normalizeSettings(JSON.parse(readFileSync(p, "utf-8")), defaults);
  } catch (e) {
    console.warn("[main] failed to parse settings; using defaults:", e);
    return normalizeSettings(null, defaults);
  }
}

function writeSettings(harness: Harness, settings: SettingsFile): void {
  const p = settingsFilePath(harness);
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf-8");
  renameSync(tmp, p);
}

ipcMain.handle("settings:get", async (_e, harness: unknown): Promise<SettingsFile> => {
  return readSettings(harnessArg(harness));
});

ipcMain.handle(
  "settings:setSelectedModel",
  async (_e, model: unknown, harness: unknown): Promise<void> => {
    const parsed = parseModelOption(model);
    if (!parsed) throw new Error("settings:setSelectedModel requires {id,name,reasoning}");
    const h = harnessArg(harness);
    const settings = readSettings(h);
    settings.selectedModel = parsed;
    writeSettings(h, settings);
  },
);

ipcMain.handle(
  "settings:setFavoriteModels",
  async (_e, models: unknown, harness: unknown): Promise<void> => {
    if (!Array.isArray(models) || models.some((m) => !parseModelOption(m))) {
      throw new Error("settings:setFavoriteModels requires an array of {id,name,reasoning}");
    }
    const h = harnessArg(harness);
    const settings = readSettings(h);
    settings.favoriteModels = parseModelOptions(models);
    writeSettings(h, settings);
  },
);

ipcMain.handle(
  "settings:setThinkingLevel",
  async (_e, level: unknown, harness: unknown): Promise<void> => {
    if (!isThinkingLevel(level)) {
      throw new Error(`settings:setThinkingLevel requires one of ${THINKING_LEVELS.join("|")}`);
    }
    const h = harnessArg(harness);
    const settings = readSettings(h);
    settings.thinkingLevel = level;
    writeSettings(h, settings);
  },
);

// ---------------- default harness for new threads ----------------
//
// OPENNETOPS_HARNESS seeds it on a fresh install; after that it follows the
// last harness the user picked for a new thread.

function harnessFilePath(): string {
  return join(app.getPath("userData"), "harness.json");
}

function readDefaultHarness(): Harness {
  const env = process.env.OPENNETOPS_HARNESS;
  const fallback: Harness = isHarness(env) ? env : "claude";
  try {
    const p = harnessFilePath();
    if (!existsSync(p)) return fallback;
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as { default?: unknown };
    return isHarness(parsed.default) ? parsed.default : fallback;
  } catch (e) {
    console.warn("[main] failed to read harness.json:", e);
    return fallback;
  }
}

ipcMain.handle("harness:getDefault", async (): Promise<Harness> => readDefaultHarness());

ipcMain.handle("harness:setDefault", async (_e, harness: unknown): Promise<void> => {
  if (!isHarness(harness)) throw new Error("harness:setDefault requires claude|codex|antigravity|pi");
  const p = harnessFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify({ default: harness }, null, 2), "utf-8");
  renameSync(tmp, p);
});

// ---------------- OpenRouter API key: encrypted secret + sidecar push ----------------
//
// The key is a secret, so it lives in its own file (encrypted via the OS keyring
// through Electron safeStorage), separate from non-secret settings.json. The
// renderer never reads it back — it only sets/clears it and queries whether one
// exists. On change (and at startup) we push the plaintext key to the running
// sidecar over the authenticated loopback so it can proxy to OpenRouter.

const apiKeyFile = new EncryptedSecretFile(
  join(app.getPath("userData"), "openrouter.key.enc"),
  safeStorage,
  "openrouter.key.enc",
);

async function readApiKey(): Promise<string | null> {
  const key = (await apiKeyFile.read())?.trim();
  return key || null;
}

async function writeApiKey(key: string): Promise<void> {
  try {
    await apiKeyFile.write(key);
  } catch (e) {
    if (e instanceof SecretUnavailableError) {
      throw new Error("OS encryption is unavailable; cannot securely store the API key");
    }
    throw e;
  }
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
  return { hasKey: (await readApiKey()) !== null };
});

ipcMain.handle("settings:setApiKey", async (_e, key: unknown): Promise<void> => {
  if (typeof key !== "string" || !key.trim()) {
    throw new Error("settings:setApiKey requires a non-empty string");
  }
  const trimmed = key.trim();
  await writeApiKey(trimmed);
  await pushApiKeyWhenReady(trimmed);
});

ipcMain.handle("settings:clearApiKey", async (): Promise<void> => {
  apiKeyFile.clear();
  await pushApiKeyWhenReady(null);
});

// ---------------- GNS3 server profile ----------------
//
// The last GNS3 server the user connected to: address + username in plain
// JSON, password (only when "remember" is ticked) encrypted with safeStorage
// like the OpenRouter key. Main performs the sidecar /gns3/connect call itself
// so a remembered password is never handed back to the renderer.

interface Gns3Profile {
  url: string;
  username: string;
}

function gns3ProfilePath(): string {
  return join(app.getPath("userData"), "gns3.json");
}

const gns3PasswordFile = new EncryptedSecretFile(
  join(app.getPath("userData"), "gns3.password.enc"),
  safeStorage,
  "gns3.password.enc",
);

function readGns3Profile(): Gns3Profile | null {
  try {
    const raw = JSON.parse(readFileSync(gns3ProfilePath(), "utf-8"));
    if (raw && typeof raw.url === "string" && raw.url.trim()) {
      return { url: raw.url, username: typeof raw.username === "string" ? raw.username : "" };
    }
  } catch {
    /* missing or unreadable: no profile */
  }
  return null;
}

async function writeGns3Profile(
  profile: Gns3Profile,
  password: string | null | undefined,
): Promise<void> {
  const p = gns3ProfilePath();
  writeFileSync(`${p}.tmp`, JSON.stringify(profile, null, 2), "utf-8");
  renameSync(`${p}.tmp`, p);
  if (password === undefined) return; // keep whatever is stored
  if (password === null) {
    gns3PasswordFile.clear();
    return;
  }
  try {
    await gns3PasswordFile.write(password);
  } catch (e) {
    // gns3:connect checked availability up front; if it changed since, don't
    // leave an old password behind for this new profile.
    gns3PasswordFile.clear();
    throw e;
  }
}

ipcMain.handle(
  "gns3:getProfile",
  async (): Promise<{ url: string; username: string; hasPassword: boolean } | null> => {
    const profile = readGns3Profile();
    if (!profile) return null;
    return { ...profile, hasPassword: gns3PasswordFile.exists() };
  },
);

ipcMain.handle("gns3:connect", async (_e, req: unknown): Promise<unknown> => {
  const r = (req ?? {}) as Record<string, unknown>;
  const url = typeof r.url === "string" ? r.url.trim() : "";
  const username = typeof r.username === "string" ? r.username.trim() : "";
  if (!url) throw new Error("GNS3 server address is required");
  const typed = typeof r.password === "string" ? r.password : null;
  const remember = r.remember === true;
  // Fail before connecting rather than silently dropping the password.
  if (remember && typed && !(await gns3PasswordFile.available())) {
    throw new Error(
      "OS encryption is unavailable, so the GNS3 password can't be remembered. " +
        "Untick \"Remember password\" to connect without saving it.",
    );
  }
  const saved = readGns3Profile();
  // No password typed: reuse the remembered one, but only for the same
  // server and user it was saved for. The saved URL is the sidecar's
  // normalized form, so compare normalized ("10.0.0.5" == "http://10.0.0.5:3080").
  const password =
    typed ??
    (saved && sameGns3Server(saved.url, url) && saved.username === username
      ? await gns3PasswordFile.read()
      : null);

  const info = await startSidecar();
  const res = await fetch(`http://127.0.0.1:${info.port}/gns3/connect`, {
    method: "POST",
    headers: { Authorization: `Bearer ${info.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ url, username: username || null, password }),
  });
  const body = (await res.json().catch(() => ({}))) as { detail?: unknown; url?: unknown };
  if (!res.ok) {
    throw new Error(typeof body?.detail === "string" ? body.detail : `HTTP ${res.status}`);
  }
  // Remember the server on success. The password follows the checkbox: a
  // typed one is saved only when ticked, and unticking forgets the stored
  // one even when it was reused for this connection.
  // Saved under the sidecar's normalized URL (e.g. "10.0.0.5" ->
  // "http://10.0.0.5:3080"), which is also what imported documents record,
  // so a document can find its server's profile to reconnect.
  const savedUrl =
    typeof body?.url === "string" ? body.url : (normalizeGns3Url(url) ?? url);
  await writeGns3Profile({ url: savedUrl, username }, gns3PasswordAfterConnect(typed, remember));
  return body;
});

ipcMain.handle("gns3:forget", async (): Promise<void> => {
  if (existsSync(gns3ProfilePath())) rmSync(gns3ProfilePath());
  gns3PasswordFile.clear();
});

// ---------------- models: OpenRouter catalog ----------------
//
// The model picker searches OpenRouter's public catalog (no key needed). It's
// fetched here rather than in the renderer so it can be cached in memory and
// on disk: the disk copy keeps the picker (and per-model limits) working when
// OpenRouter is unreachable.

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const CATALOG_TTL_MS = 10 * 60 * 1000;

interface CatalogSnapshot {
  /** Epoch ms of the successful fetch; 0 when no catalog was ever fetched. */
  fetchedAt: number;
  models: CatalogModel[];
}

let catalogCache: CatalogSnapshot | null = null;

function catalogFilePath(): string {
  return join(app.getPath("userData"), "openrouter-models.json");
}

function readCatalogFile(): CatalogSnapshot | null {
  const p = catalogFilePath();
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as Partial<CatalogSnapshot>;
    if (typeof parsed.fetchedAt !== "number" || !Array.isArray(parsed.models)) return null;
    return { fetchedAt: parsed.fetchedAt, models: parsed.models.filter(isCatalogModel) };
  } catch (e) {
    console.warn("[main] failed to read openrouter-models.json:", e);
    return null;
  }
}

function writeCatalogFile(snapshot: CatalogSnapshot): void {
  const p = catalogFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(snapshot), "utf-8");
  renameSync(tmp, p);
}

async function getCatalog(force: boolean): Promise<CatalogSnapshot> {
  if (!force && catalogCache && Date.now() - catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return catalogCache;
  }
  try {
    const res = await fetch(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`OpenRouter catalog HTTP ${res.status}`);
    const models = parseCatalog(await res.json());
    if (models.length === 0) throw new Error("OpenRouter catalog was empty");
    catalogCache = { fetchedAt: Date.now(), models };
    try {
      writeCatalogFile(catalogCache);
    } catch (e) {
      console.warn("[main] failed to write openrouter-models.json:", e);
    }
    return catalogCache;
  } catch (e) {
    console.warn("[main] models:catalog fetch failed; using cached copy:", e);
    // Keep the stale fetchedAt so the next call retries the network.
    catalogCache = catalogCache ?? readCatalogFile();
    return catalogCache ?? { fetchedAt: 0, models: [] };
  }
}

ipcMain.handle(
  "models:catalog",
  async (_e, force: unknown, harness: unknown): Promise<CatalogSnapshot> => {
    const h = harnessArg(harness);
    if (h === "claude") return claudeCatalog(force === true);
    if (h === "codex") return codexCatalog(force === true);
    if (h === "antigravity") return antigravityCatalog(force === true);
    return getCatalog(force === true);
  },
);

registerClaudeIpc();
registerCodexIpc();
registerAntigravityIpc();

ipcMain.handle("dialog:credPath", async (): Promise<string | null> => {
  if (!mainWindow) return null;
  // Default to Documents rather than the working directory, which for an
  // installed build is under Program Files / the install dir.
  const defaultDir = join(app.getPath("documents"), "OpenNetOps");
  mkdirSync(defaultDir, { recursive: true });
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Select / create credential file",
    defaultPath: join(defaultDir, "creds.enc"),
    filters: [{ name: "Encrypted credentials", extensions: ["enc"] }],
  });
  return result.canceled ? null : result.filePath ?? null;
});

// ---------------- lifecycle ----------------

/** Approve every path already persisted by chats/operations, so threads bound
 *  to them in earlier runs can still be reopened from the inbox. */
function seedApprovedTopologyPaths(): void {
  for (const s of readChatStore().sessions) {
    if (typeof s?.topologyPath === "string") approveTopologyPath(s.topologyPath);
  }
  for (const o of readOperationStore().operations) {
    if (typeof o?.topologyPath === "string") approveTopologyPath(o.topologyPath);
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  seedApprovedTopologyPaths();
  // Kick the sidecar off early so it's warm by the time the renderer asks.
  // The announce path pushes the stored OpenRouter key on every (re)start.
  startSidecar().catch((e) => console.error("[main] sidecar start failed:", e));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Nothing in the app opens windows or navigates; a link that tries to (say,
// one in model output) must not load a remote page in a window that carries
// the preload API.
app.on("web-contents-created", (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    const devUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
    const sameApp = devUrl
      ? url.startsWith(new URL(devUrl).origin)
      : url === contents.getURL();
    if (!sameApp) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// will-quit, not before-quit: a window's close handler (unsaved changes) can
// still cancel the quit after before-quit, and the sidecar must survive that.
app.on("will-quit", () => {
  quitting = true;
  if (respawnTimer) {
    clearTimeout(respawnTimer);
    respawnTimer = null;
  }
  stopSidecar();
  stopAllClaudeSessions();
  stopAllCodexSessions();
  stopAllAntigravitySessions();
});

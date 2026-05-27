import { app, BrowserWindow, Menu, dialog, ipcMain } from "electron";
import { spawn, ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..", "..", "..");

// Load OPENROUTER_API_KEY from project-root .env at startup so the renderer
// can request it via IPC without parsing dotenv itself.
function loadDotenv(): void {
  const envPath = join(PROJECT_ROOT, ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
  }
}
loadDotenv();

interface SidecarInfo {
  port: number;
  token: string;
}

let mainWindow: BrowserWindow | null = null;
let sidecarProcess: ChildProcess | null = null;
let sidecarReady: Promise<SidecarInfo> | null = null;

function findPython(): string {
  // Prefer the backend venv we set up in Phase 1.
  const venvPython =
    process.platform === "win32"
      ? join(PROJECT_ROOT, "backend", ".venv", "Scripts", "python.exe")
      : join(PROJECT_ROOT, "backend", ".venv", "bin", "python");
  if (existsSync(venvPython)) return venvPython;
  // Fallback to PATH; user gets a helpful error if it's not netmiko-equipped.
  return process.platform === "win32" ? "python" : "python3";
}

function startSidecar(): Promise<SidecarInfo> {
  if (sidecarReady) return sidecarReady;
  sidecarReady = new Promise((resolveInfo, rejectInfo) => {
    const python = findPython();
    const backendDir = join(PROJECT_ROOT, "backend");
    console.log(`[main] starting sidecar: ${python} -m opennetops_backend.main`);
    const child = spawn(python, ["-m", "opennetops_backend.main", "--port", "0"], {
      cwd: backendDir,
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
            console.log(`[main] sidecar ready on port ${info.port}`);
            resolveInfo(info);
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
    });
    child.on("error", (err) => {
      if (!resolved) rejectInfo(err);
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
      sandbox: false,
    },
  });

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

ipcMain.handle("env:openrouterKey", async (): Promise<string> => {
  const k = process.env.OPENROUTER_API_KEY;
  if (!k) throw new Error("OPENROUTER_API_KEY not set in project .env");
  return k;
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
  return { path, contents };
});

ipcMain.handle(
  "dialog:saveTopology",
  async (_e, defaultPath?: string): Promise<string | null> => {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "Save topology",
      defaultPath: defaultPath ?? "Untitled.onops",
      filters: [
        { name: "OpenNetOps topology", extensions: ["onops"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    return result.canceled ? null : result.filePath ?? null;
  },
);

ipcMain.handle(
  "fs:writeTopology",
  async (_e, path: string, contents: string): Promise<void> => {
    writeFileSync(path, contents, "utf-8");
  },
);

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
  stopSidecar();
});

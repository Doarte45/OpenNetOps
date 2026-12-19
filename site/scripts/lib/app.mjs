// Launch the built OpenNetOps app headless and drive its window over the
// Chrome DevTools Protocol.
//
// The app runs on a private Xvfb display with its own XDG_CONFIG_HOME, so it
// never touches the user's settings, Threads or Vault and never opens on the
// real desktop. Electron would still pick the session's Wayland display, so
// WAYLAND_DISPLAY is dropped and X11 forced.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// Not 9333, which other headless runs of the app commonly use.
const CDP_PORT = 9343;

export async function launchApp({ appDir, width, height, scale, display = ":97", env: extraEnv = {} }) {
  const electron = join(appDir, "node_modules", "electron", "dist", "electron");
  if (!existsSync(join(appDir, "out", "main"))) throw new Error("app/out is missing: run npm run build in app/ first");
  if (!existsSync(electron)) throw new Error("Electron binary missing: run node node_modules/electron/install.js in app/");
  await assertPortFree(CDP_PORT);

  const xvfb = spawn("Xvfb", [display, "-screen", "0", "3840x2400x24", "-nolisten", "tcp"], { stdio: "ignore" });
  await sleep(500);

  const config = mkdtempSync(join(tmpdir(), "onops-shots-"));
  const env = { ...process.env, ...extraEnv, DISPLAY: display, XDG_CONFIG_HOME: config };
  delete env.WAYLAND_DISPLAY;
  delete env.ELECTRON_RENDERER_URL;
  const app = spawn(
    electron,
    [".", `--remote-debugging-port=${CDP_PORT}`, "--ozone-platform=x11", "--window-size=1920,1200"],
    { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  let log = "";
  app.stdout.on("data", (d) => (log += d));
  app.stderr.on("data", (d) => (log += d));

  const close = async () => {
    // A dirty Topology makes the app ignore SIGTERM, and the sidecar shares
    // the process group, so kill the whole group.
    try {
      process.kill(-app.pid, "SIGKILL");
    } catch {}
    xvfb.kill("SIGKILL");
    await sleep(300);
    rmSync(config, { recursive: true, force: true });
  };

  try {
    const target = await waitForPage(CDP_PORT);
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    // Lay the page out at exactly width x height CSS pixels, rendered at
    // `scale`, whatever size the window really is.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
    return { cdp, close, log: () => log };
  } catch (e) {
    await close();
    throw new Error(`${e.message}\n--- app output ---\n${log}`);
  }
}

async function assertPortFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });
  } catch {
    return;
  }
  throw new Error(`Port ${port} is taken (an earlier run still alive?). Kill it before capturing.`);
}

async function waitForPage(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      const page = (await res.json()).find((t) => t.type === "page");
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("The app window never appeared");
}

/** A minimal CDP client: send(method, params) and on(event, handler). */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const handlers = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data ?? ""}`));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const h of handlers.get(msg.method) ?? []) h(msg.params);
    }
  });
  const cdp = {
    send(method, params = {}) {
      const id = nextId++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    on(method, handler) {
      handlers.set(method, [...(handlers.get(method) ?? []), handler]);
    },
    /** Evaluate an expression (or async function body) in the page and return its value. */
    async eval(expression) {
      const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
  };
  return cdp;
}

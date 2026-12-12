// Drive the built app headless (Linux) and take screenshots for pull requests.
//
//   node scripts/screenshot.mjs start          launch out/ under Xvfb, fresh profile
//   node scripts/screenshot.mjs eval '<js>'    run JS in the window, print the result
//   node scripts/screenshot.mjs shot <file>    save the window as a PNG
//   node scripts/screenshot.mjs stop           kill the app and delete its profile
//
// Run `npm run build` first: start launches what's in out/. The profile is a
// new empty folder each start, so no saved GNS3 server, Vault or settings from
// your own install shows up on screen. One instance at a time; its state lives
// in the OS temp folder.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STATE = join(tmpdir(), "opennetops-screenshot.json");
const PORT = 9335;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = (msg) => {
  console.error(`screenshot: ${msg}`);
  process.exit(1);
};

function readState() {
  if (!existsSync(STATE)) die("not running; run `start` first");
  return JSON.parse(readFileSync(STATE, "utf8"));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
  return res.json();
}

function portInUse(port) {
  return new Promise((ok) => {
    const sock = connect({ port, host: "127.0.0.1" });
    sock.setTimeout(2000);
    sock.on("connect", () => (sock.destroy(), ok(true)));
    sock.on("error", () => ok(false));
    sock.on("timeout", () => (sock.destroy(), ok(false)));
  });
}

// Xvfb picks a free display and writes its number to fd 3.
function startXvfb() {
  return new Promise((ok, fail) => {
    const x = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], {
      stdio: ["ignore", "ignore", "ignore", "pipe"],
      detached: true,
    });
    const timer = setTimeout(() => {
      x.kill("SIGKILL");
      fail(new Error("Xvfb didn't report a display within 10s"));
    }, 10000);
    x.on("error", () => {
      clearTimeout(timer);
      fail(new Error("Xvfb not found; install xvfb"));
    });
    x.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`Xvfb exited (code ${code}) before reporting a display`));
    });
    x.stdio[3].on("data", (d) => {
      clearTimeout(timer);
      ok({ pid: x.pid, display: `:${String(d).trim()}` });
    });
    x.unref();
  });
}

async function start() {
  if (existsSync(STATE)) die("already running; run `stop` first");
  if (!existsSync(join(APP, "out", "main", "main.js"))) die("app/out is missing; run `npm run build`");
  const electron = join(APP, "node_modules", "electron", "dist", "electron");
  if (!existsSync(electron)) die("electron binary missing; run `node node_modules/electron/install.js` in app/");
  // A leftover instance (or anything else) on the port would answer our CDP calls.
  if (await portInUse(PORT)) {
    die(`port ${PORT} is already in use; stop whatever holds it (ss -ltnp | grep ${PORT})`);
  }

  const xvfb = await startXvfb();
  const profile = mkdtempSync(join(tmpdir(), "opennetops-profile-"));
  const env = { ...process.env, DISPLAY: xvfb.display, XDG_CONFIG_HOME: profile };
  // Electron picks the desktop's Wayland session over DISPLAY unless told not to.
  delete env.WAYLAND_DISPLAY;
  const app = spawn(electron, [".", "--ozone-platform=x11", `--remote-debugging-port=${PORT}`], {
    cwd: APP,
    env,
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
  app.unref();
  writeFileSync(STATE, JSON.stringify({ app: app.pid, xvfb: xvfb.pid, profile }));

  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if (!alive(app.pid)) {
      await stop();
      die("the app exited during startup");
    }
    try {
      const page = (await fetchJson(`http://127.0.0.1:${PORT}/json/list`)).find((t) => t.type === "page");
      if (page && (await evaluate("document.readyState")) === "complete") {
        console.log(`running (display ${xvfb.display}, profile ${profile})`);
        return;
      }
    } catch {
      // not listening yet
    }
  }
  await stop();
  die("the window didn't load within 30s");
}

// One CDP command on the app's page. Times out so a stuck page can't hang us.
async function cdp(method, params = {}) {
  const page = (await fetchJson(`http://127.0.0.1:${PORT}/json/list`)).find((t) => t.type === "page");
  if (!page) die("no app window found");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(`${method} timed out`)), 15000);
      ws.onerror = () => fail(new Error("CDP connection failed"));
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) fail(new Error(msg.error.message));
        else ok(msg.result);
      };
    });
  } finally {
    ws.close();
  }
}

async function evaluate(expression) {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

async function shot(file) {
  if (!file) die("usage: shot <file.png>");
  const { data } = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(resolve(file));
}

async function stop() {
  if (!existsSync(STATE)) return;
  const s = JSON.parse(readFileSync(STATE, "utf8"));
  // SIGKILL the whole group: a dirty Topology makes the app ignore SIGTERM, and
  // the sidecar is in the app's group.
  for (const pid of [s.app, s.xvfb]) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  rmSync(s.profile, { recursive: true, force: true });
  rmSync(STATE, { force: true });
}

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === "start") await start();
  else if (cmd === "eval") {
    readState();
    const v = await evaluate(arg ?? die("usage: eval '<js>'"));
    console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
  } else if (cmd === "shot") {
    readState();
    await shot(arg);
  } else if (cmd === "stop") await stop();
  else die("usage: start | eval '<js>' | shot <file.png> | stop");
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}

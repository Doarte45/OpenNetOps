// UI screenshot harness. Loads the built renderer (out/renderer) with the real
// preload, but answers every IPC channel and sidecar HTTP route from fixtures,
// so no real chats, settings, credentials or devices are touched. Captures a
// fixed set of scenes to the directory given as the first argument
// (default: ./ui-shots).
//
//   npx electron-vite build && npx electron scripts/ui-shots.cjs <outDir>
const { app, BrowserWindow, ipcMain } = require("electron");
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { join, resolve } = require("node:path");
const http = require("node:http");

const ROOT = resolve(__dirname, "..");
const OUT = resolve(process.argv.find((a, i) => i > 1 && !a.startsWith("-") && !a.endsWith(".cjs")) ?? join(ROOT, "ui-shots"));
// UI_TOPO loads a different .onops (e.g. one produced by an agent tool).
const TOPO_PATH = process.env.UI_TOPO ? resolve(process.env.UI_TOPO) : resolve(ROOT, "..", "samples", "LLMnetopsLab.onops");
// UI_W / UI_H / UI_RIGHT_WIDTH reproduce smaller windows and a resized chat panel.
const W = Number(process.env.UI_W) || 1600;
const H = Number(process.env.UI_H) || 960;

// Separate profile so localStorage etc. never mixes with the real app.
app.setPath("userData", require("node:fs").mkdtempSync(join(require("node:os").tmpdir(), "onops-shots-")));

const now = Date.now();
const day = 86_400_000;
const usage = (input, output, cost) => ({
  input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { total: cost },
});

const chatMessages = [
  { role: "user", content: [{ type: "text", text: "Show me the routing table on Branch1 and check it can reach HQ." }], timestamp: now - 3 * 60_000 },
  {
    role: "assistant",
    content: [
      { type: "text", text: "I'll pull the routing table and ping HQ from Branch1." },
      {
        type: "toolCall", id: "call_1", name: "run_commands",
        arguments: { batches: [{ device: "Branch1", mode: "show", commands: ["show ip route", "ping 10.0.0.1"] }] },
      },
    ],
    stopReason: "toolUse", usage: usage(5200, 140, 0.021), timestamp: now - 3 * 60_000 + 2000,
  },
  {
    role: "toolResult", toolCallId: "call_1", toolName: "run_commands", isError: false,
    content: [{ type: "text", text: JSON.stringify({ batches: [{ device: "Branch1", mode: "show", ok: true, error: null, results: [
      { command: "show ip route", output: "C  10.0.1.0/24 is directly connected, eth0\nC  10.12.0.0/30 is directly connected, eth1\nO  10.0.0.0/24 [110/2] via 10.12.0.1, eth1\nO  10.0.2.0/24 [110/3] via 10.12.0.1, eth1", truncated: false, duration_ms: 412 },
      { command: "ping 10.0.0.1", output: "!!!!!\nSuccess rate is 100 percent (5/5), round-trip min/avg/max = 1/2/4 ms", truncated: false, duration_ms: 1210 },
    ] }] }) }],
    timestamp: now - 3 * 60_000 + 4000,
  },
  {
    role: "assistant",
    content: [{ type: "text", text:
      "[Branch1](onops://device/Branch1) is healthy and reaches [HQ](onops://device/HQ) with 100% success (2 ms average).\n\n" +
      "- Two connected networks: `10.0.1.0/24` on eth0 and the `10.12.0.0/30` uplink on eth1.\n" +
      "- Two OSPF routes, both learned from HQ at `10.12.0.1`.\n" +
      "- Traffic to [Branch2](onops://device/Branch2) takes the long way **via HQ** (cost 3), even though the two branches are directly linked.\n\n" +
      "Want me to enable OSPF on the [Branch1 ↔ Branch2](onops://link/Branch1/Branch2) link? That's a config change, so I'll show you the commands first." }],
    stopReason: "stop", usage: usage(5900, 260, 0.024), timestamp: now - 3 * 60_000 + 9000,
  },
];

const sessions = [
  { id: "s1", title: "Branch1 routing check", topologyPath: TOPO_PATH, createdAt: now - 4 * 60_000, updatedAt: now - 2 * 60_000, messages: chatMessages, titleGenerated: true, status: "open" },
  { id: "s2", title: "Three Site WAN Topology", topologyPath: TOPO_PATH, createdAt: now - 3 * day, updatedAt: now - 3 * day, messages: chatMessages.slice(0, 1), titleGenerated: true, status: "open" },
  { id: "s3", title: "OSPF cost tuning on HQ", topologyPath: TOPO_PATH, createdAt: now - 9 * day, updatedAt: now - 9 * day, messages: chatMessages.slice(0, 1), titleGenerated: true, status: "settled", settledAt: now - 8 * day },
  { id: "s4", title: "Current Network Topology", topologyPath: "C:/labs/test.onops", createdAt: now - 20 * day, updatedAt: now - 20 * day, messages: chatMessages.slice(0, 1), titleGenerated: true, status: "open" },
  { id: "s5", title: "How does the current topology route?", topologyPath: "C:/labs/Setup.onops", createdAt: now - 40 * day, updatedAt: now - 40 * day, messages: chatMessages.slice(0, 1), titleGenerated: true, status: "open" },
];

const operations = [
  { id: "o1", topologyPath: TOPO_PATH, startedAt: now - 3 * 60_000, durationMs: 1622, source: "agent", request: "Show me the routing table on Branch1", approval: "not_required", devices: ["Branch1"], status: "ok", batches: null },
  { id: "o2", topologyPath: TOPO_PATH, startedAt: now - day, durationMs: 2400, source: "agent", request: "Set OSPF cost on HQ eth2", approval: "approved", devices: ["HQ"], status: "ok", batches: null },
  { id: "o3", topologyPath: TOPO_PATH, startedAt: now - 2 * day, durationMs: 800, source: "quick_action", request: "show interfaces", approval: "not_required", devices: ["Branch2"], status: "failed", batches: null, error: "timeout" },
];

const model = { id: "anthropic/claude-opus-5.5", name: "Claude Opus 5.5", reasoning: true, vision: true };
const catalog = { fetchedAt: now, models: [] };

function mockIpc(port, getWin) {
  const topo = () => ({ path: TOPO_PATH, contents: readFileSync(TOPO_PATH, "utf-8") });
  const h = {
    "sidecar:info": () => ({ port, token: "shots" }),
    // Like main: answer the dialog, then broadcast topology:opened (which is
    // what binds a fresh chat to the file).
    "dialog:openTopology": () => {
      setTimeout(() => getWin()?.webContents.send("topology:opened", TOPO_PATH), 0);
      return topo();
    },
    "topology:openExample": () => ({ path: resolve(ROOT, "..", "samples", "Setup.onops"), contents: readFileSync(resolve(ROOT, "..", "samples", "Setup.onops"), "utf-8") }),
    "topology:openPath": topo,
    "topology:save": () => TOPO_PATH,
    "topology:saveAs": () => TOPO_PATH,
    "app:info": () => ({ version: "0.1.0", logsDir: OUT }),
    "app:openLogs": () => {},
    "dialog:credPath": () => null,
    "chats:list": () => sessions,
    "chats:save": () => {},
    "chats:delete": () => {},
    "chats:rebindPath": () => {},
    "operations:list": () => operations,
    "operations:save": () => {},
    "operations:delete": () => {},
    "operations:rebindPath": () => {},
    "settings:get": () => ({ selectedModel: model, favoriteModels: [model], thinkingLevel: "medium" }),
    "settings:setSelectedModel": () => {},
    "settings:setFavoriteModels": () => {},
    "settings:setThinkingLevel": () => {},
    "settings:getApiKeyStatus": () => ({ hasKey: true }),
    "settings:setApiKey": () => {},
    "settings:clearApiKey": () => {},
    "models:catalog": () => catalog,
  };
  for (const [ch, fn] of Object.entries(h)) ipcMain.handle(ch, fn);
  ipcMain.on("topology:setDirty", () => {});
  ipcMain.on("topology:reset", () => {});
}

function mockSidecar() {
  return new Promise((res) => {
    const server = http.createServer((req, resp) => {
      resp.setHeader("Access-Control-Allow-Origin", "*");
      resp.setHeader("Access-Control-Allow-Headers", "*");
      resp.setHeader("Access-Control-Allow-Methods", "*");
      if (req.method === "OPTIONS") return resp.end();
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        resp.setHeader("Content-Type", "application/json");
        const url = req.url || "";
        let out = {};
        if (url.startsWith("/healthz")) out = { status: "ok" };
        else if (url.startsWith("/vendors")) out = { vendors: ["fake", "cisco_ios", "arista_eos", "juniper_junos"] };
        else if (url.startsWith("/topology")) {
          let n = 0;
          try { n = JSON.parse(body).document.topology.nodes.length; } catch {}
          out = { devices_indexed: n, warnings: [{ code: "missing_mgmt_ip", message: "PC1 has no management IP", node: "PC1", severity: "warning" }] };
        } else if (url.startsWith("/creds")) out = { refs: [] };
        else if (url.startsWith("/test_connection")) out = { ok: true, error: null };
        resp.end(JSON.stringify(out));
      });
    });
    server.listen(0, "127.0.0.1", () => res(server.address().port));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page: click the first element matching `sel` whose text contains `text`.
const clickJs = (sel, text) => `(() => {
  const els = [...document.querySelectorAll(${JSON.stringify(sel)})];
  const el = els.find((e) => ${JSON.stringify(text ?? "")} === "" || (e.textContent || "").includes(${JSON.stringify(text ?? "")}));
  if (!el) return false;
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  el.click();
  return true;
})()`;

app.whenReady().then(async () => {
  mkdirSync(OUT, { recursive: true });
  const port = await mockSidecar();
  let win = null;
  mockIpc(port, () => win);
  win = new BrowserWindow({
    width: W, height: H, show: false, backgroundColor: "#0f0f11",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#161618", symbolColor: "#a1a1aa", height: 38 },
    // Offscreen rendering always paints (a plain hidden window can skip
    // layers), and unthrottled so timers and animations keep running.
    webPreferences: { preload: join(ROOT, "out", "preload", "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true },
  });
  win.webContents.on("console-message", (_e, level, msg) => { if (level >= 2) console.log("[renderer]", msg); });
  // Captures should show settled UI, not frames mid-animation: emulate
  // reduced motion, which the app's CSS and auto-animate both honour.
  // Set on a blank page first so it's already in effect when the app's
  // scripts start (the emulation carries over the navigation).
  await win.loadURL("about:blank");
  win.webContents.debugger.attach("1.3");
  await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await win.loadFile(join(ROOT, "out", "renderer", "index.html"));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  if (process.env.UI_RIGHT_WIDTH) {
    await js(`localStorage.setItem("opennetops.rightWidth", ${JSON.stringify(process.env.UI_RIGHT_WIDTH)})`);
    await win.loadFile(join(ROOT, "out", "renderer", "index.html"));
  }
  const shot = async (name) => {
    await sleep(700);
    const img = await win.webContents.capturePage();
    writeFileSync(join(OUT, `${name}.png`), img.toPNG());
    console.log("wrote", name);
  };
  const key = (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };

  try {
    await sleep(1500);
    if (process.env.UI_DEBUG_OVERFLOW) {
      console.log(await js(`(() => {
        const col = document.querySelector('.right-col'); if (!col) return 'no right-col';
        const r = col.getBoundingClientRect();
        const out = ['right-col ' + Math.round(r.left) + '..' + Math.round(r.right) + ' sw=' + col.scrollWidth + ' cw=' + col.clientWidth];
        for (const e of col.querySelectorAll('*')) {
          const b = e.getBoundingClientRect();
          if (b.right > r.right + 1 && b.width > 0) out.push(e.tagName + '.' + e.className + ' w=' + Math.round(b.width) + ' right=' + Math.round(b.right) + ' minW=' + getComputedStyle(e).minWidth);
        }
        return out.slice(0, 25).join(' | ');
      })()`));
    }
    await shot("01-empty");

    // Open the fixture topology through File → Open…
    await js(clickJs(".file-menu-button", "File"));
    await sleep(200);
    await js(clickJs(".file-menu-popover button", "Open"));
    await sleep(1500);
    await shot("02-topology");

    // Open the populated thread.
    await js(clickJs(".thread-row", "Branch1 routing check"));
    await sleep(1200);
    await shot("03-chat");

    // Select a node on the canvas.
    await js(`(() => { const n = [...document.querySelectorAll('.react-flow__node')].find(e => e.textContent.includes('HQ')); if (!n) return false; const r = n.getBoundingClientRect(); const o = { bubbles: true, view: window, button: 0, clientX: r.x + r.width/2, clientY: r.y + r.height/2 }; n.dispatchEvent(new MouseEvent('mousedown', o)); n.dispatchEvent(new MouseEvent('mouseup', o)); n.dispatchEvent(new MouseEvent('click', o)); return true; })()`);
    await sleep(800);
    await shot("04-selected");

    // Devices palette side view.
    await js(`(() => { const b = [...document.querySelectorAll('.activity-bar button')]; const d = b.find(x => /device/i.test(x.title || x.getAttribute('aria-label') || '')); if (d) d.click(); return !!d; })()`);
    await sleep(500);
    await shot("05-devices");

    // Command palette.
    key("K", ["control"]);
    await sleep(500);
    await shot("06-command-palette");
    key("Escape");
  } catch (e) {
    console.error(e);
  }
  app.quit();
});

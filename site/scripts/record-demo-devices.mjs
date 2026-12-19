#!/usr/bin/env node
// Re-record the web demo's device output (app/demo/devices.json) from the
// real app: each Scenario (app/demo/scenarios.ts) runs in its own Thread on
// the example Topology, the scripted agent answering, the Simulator running
// the commands, and every /execute and /execute/stream answer is saved. Run
// it after changing a Scenario or the Simulator.
//
//   cd app && npm run build
//   cd site && node scripts/record-demo-devices.mjs
//
// The State panel's check is recorded before the Scenarios and again after
// the fix Scenario, which runs last: it is the only one that changes the
// network, and what is recorded after its commit is marked `fixed`.
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { launchApp } from "./lib/app.mjs";
import { pageHelpers } from "./lib/page.mjs";
import { installReplay, SCENARIOS } from "./lib/replay.mjs";
import { scriptedRuns } from "../../app/demo/scenarios.ts";

const here = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(here, "../../app");
const OUT = resolve(APP_DIR, "demo/devices.json");
const ROUTES = ["/execute", "/execute/stream"];

const app = await launchApp({ appDir: APP_DIR, width: 1440, height: 900, scale: 1, env: { OPENNETOPS_HARNESS: "pi" } });
const pending = new Map();
const recorded = [];
let fixed = false;
try {
  const { cdp } = app;
  const page = pageHelpers(cdp, here);
  await cdp.send("Network.enable", { maxPostDataSize: 1e7 });
  cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
    const path = new URL(request.url).pathname;
    if (!ROUTES.includes(path)) return;
    const body = JSON.parse(request.postData ?? "null");
    // Stamped when sent: answers to the commit itself come before the fix.
    pending.set(requestId, { path, request: body, fixed });
    if (body?.batches?.some((b) => b.mode === "config")) fixed = true;
  });
  cdp.on("Network.loadingFinished", async ({ requestId }) => {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    const { body, base64Encoded } = await cdp.send("Network.getResponseBody", { requestId });
    const text = base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body;
    // /execute/stream is NDJSON and is replayed as text; /execute is JSON.
    recorded.push({ ...entry, response: entry.path === "/execute" ? JSON.parse(text) : text });
  });

  await page.waitFor(`document.querySelector('button[aria-label="Toggle agent panel"]')`, "the app to load");
  await sleep(1500);
  await installReplay(cdp);
  await page.clickEl("button", "Open example topology");
  await page.waitFor(page.find(".react-flow__node", "Branch2"), "the example Topology");
  // Let the sidecar index the Topology first, or the ping finds no PC1.
  await sleep(1500);

  /** The State panel's check, as the visitor runs it: one Operation. */
  async function recordStateCheck() {
    const expected = recorded.length + 1;
    console.log(`recording: the state check (fixed: ${fixed})`);
    await page.clickEl('button[aria-label="State"]');
    await page.clickEl(".state-check-btn");
    for (const end = Date.now() + 60_000; recorded.length < expected; await sleep(250)) {
      if (Date.now() > end) throw new Error("Timed out recording the state check");
    }
    await sleep(1000);
    await page.clickEl('button[aria-label="Threads"]');
  }

  await recordStateCheck();
  const ordered = [...SCENARIOS.filter((s) => !s.turns.some(configures)), ...SCENARIOS.filter((s) => s.turns.some(configures))];
  for (const [i, scenario] of ordered.entries()) {
    if (i > 0) {
      await page.clickEl('button[aria-label="New thread"]');
      await sleep(800);
    }
    const expected = recorded.length + scriptedRuns(scenario).length;
    console.log(`recording: ${scenario.prompt}`);
    await page.typeInto(".composer textarea, textarea", scenario.prompt);
    await page.pressEnter();
    if (scenario.turns.some(configures)) {
      await page.waitFor(page.find("button", "Approve & Run"), "the Approval card");
      await page.clickEl("button", "Approve & Run");
    }
    for (const end = Date.now() + 60_000; recorded.length < expected; await sleep(250)) {
      if (Date.now() > end) throw new Error(`Timed out recording "${scenario.prompt}": ${recorded.length}/${expected}`);
    }
    // The last turn streams in after the last command.
    await sleep(2000);
  }
  await recordStateCheck();
} catch (e) {
  console.error(app.log());
  throw e;
} finally {
  await app.close();
}

function configures(turn) {
  return turn.call?.args?.batches?.some((b) => b.mode === "config") ?? false;
}

writeFileSync(OUT, JSON.stringify(recorded, null, 1) + "\n");
console.log(`Recorded ${recorded.length} device answers into ${OUT}. Run npm test in app/ to check them against the Scenarios.`);

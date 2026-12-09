#!/usr/bin/env node
// Regenerate the site's screenshots from the real app.
//
//   cd app && npm run build                 # the capture drives app/out
//   cd site && npm run screenshots          # Simulator scenes only
//   cd site && node --env-file=../.env scripts/capture-screenshots.mjs --gns3
//                                           # ...plus the GNS3 scenes
//
// Each scene is written to src/assets/screenshots/<name>-dark.webp and
// <name>-light.webp. Review the images, then commit them.
//
// What's in the shots is demo data only. The Simulator scenes use the example
// Topology (samples/Setup.onops) and a scripted agent (lib/replay.mjs), so no
// API key, LLM or lab is involved. The GNS3 scenes use a dedicated demo
// project on the server and reach it through a local forward, so the server
// address never appears; the project list is filtered to the demo project.
// The app runs headless with a throwaway config directory, so your own
// settings, Threads and Vault are never read or changed.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { launchApp } from "./lib/app.mjs";
import { forwardGns3, gns3Api, gns3Config, prepareDemoProject, DEMO_PROJECT } from "./lib/gns3.mjs";
import { pageHelpers } from "./lib/page.mjs";
import { installReplay, PROMPT } from "./lib/replay.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(here, "../../app");
const OUT_DIR = resolve(here, "../src/assets/screenshots");
// CSS pixels of the app window, rendered at 2x for sharp screenshots.
const VIEW = { width: 1440, height: 900, scale: 2 };

async function withApp(fn) {
  // OPENNETOPS_HARNESS=pi: new Threads use the built-in agent, whose LLM calls
  // go through the sidecar proxy that lib/replay.mjs answers.
  const app = await launchApp({ appDir: APP_DIR, ...VIEW, env: { OPENNETOPS_HARNESS: "pi" } });
  try {
    const page = pageHelpers(app.cdp, OUT_DIR);
    // Panel widths are per-window preferences in localStorage; set them, then
    // reload so the layout picks them up.
    await app.cdp.eval(`localStorage.setItem("opennetops.rightWidth", "500"); localStorage.setItem("opennetops.panelWidth", "250"); localStorage.setItem("opennetops.terminalHeight", "300")`);
    await app.cdp.send("Page.reload");
    await page.waitFor(`document.querySelector('button[aria-label="Toggle agent panel"]')`, "the app to load");
    await sleep(1500);
    await fn(app.cdp, page);
  } catch (e) {
    console.error(app.log());
    throw e;
  } finally {
    await app.close();
  }
}

const fitView = async (page) => {
  await page.clickEl(".react-flow__controls-fitview");
  await sleep(600);
};

/** Dismiss the Simulator's path result chip left by the agent's ping. */
const closePathChip = (cdp) => cdp.eval(`document.querySelector(".sim-path-chip button")?.click()`);

// The hero is the whole window; each feature is a close crop of the part of
// the UI it's about, so its details stay legible on the page.
async function simulatorScenes(cdp, page) {
  await installReplay(cdp);
  await page.clickEl("button", "Open example topology");
  await page.waitFor(page.find(".react-flow__node", "Branch2"), "the example Topology");
  await fitView(page);

  console.log("approval");
  await page.typeInto(".composer textarea, textarea", PROMPT);
  await page.pressEnter();
  await page.waitFor(page.find("button", "Approve & Run"), "the Approval card");
  await sleep(1500);
  // The agent's finding, the proposed config Batch and the Approval card.
  await page.capture("approval", { clip: [[".msg.assistant", "Found it"], ".msg.approval"], pad: 12 });
  // The failed path on the canvas, PC1 to PC4, lost at Branch2 on the way back.
  await page.capture("approval-path", {
    clip: [[".react-flow__node", "PC1"], [".react-flow__node", "HQ"], [".react-flow__node", "PC4"], ".sim-path-badge"],
    pad: 28,
  });

  console.log("hero");
  await page.clickEl("button", "Approve & Run");
  await page.waitFor(page.find(".msg", "Fixed."), "the agent's summary");
  await sleep(1500);
  await page.capture("hero");

  console.log("terminal");
  await closePathChip(cdp);
  await page.mouseClick(".react-flow__node", "Branch2", -20);
  await page.clickEl(".inspector button", "Terminal");
  await page.waitFor(`document.activeElement?.classList.contains("xterm-helper-textarea")`, "the Terminal session");
  await sleep(1500);
  await cdp.send("Input.insertText", { text: "show ip route" });
  await page.pressEnter();
  await sleep(1500);
  await page.clickEl('button[aria-label="Close inspector"]');
  await page.capture("terminal", { clip: [".terminal-dock"] });

  console.log("editor");
  await page.setPanel("Toggle terminal", false);
  await page.setPanel("Toggle side panel", false);
  await fitView(page);
  await page.mouseClick(".react-flow__node", "Branch1", -20);
  await sleep(800);
  await page.capture("editor", { clip: [".canvas-host"] });
  await page.setPanel("Toggle side panel", true);
  await page.clickEl('.activity-bar button[aria-label="Devices"], button[aria-label="Devices"]');
  await sleep(500);
  await page.capture("editor-palette", { clip: [".palette-search", ".palette-hint"], pad: 12 });
}

async function gns3Scenes(cdp, page, cfg) {
  await page.clickEl("button", "Open from GNS3");
  await page.typeInto(".gns3-modal input", "localhost:3080");
  await page.typeInto(".gns3-modal .field-grid div:nth-child(1) input", cfg.username);
  await page.typeInto(".gns3-modal .field-grid div:nth-child(2) input", cfg.password);
  await cdp.eval(`(() => { const c = document.querySelector(".gns3-remember input"); if (c?.checked) c.click(); })()`);
  await page.clickEl(".gns3-modal button.approve");
  await page.waitFor(`document.querySelector(".gns3-project-list")`, "the GNS3 project list");
  // Only the demo project: the server's other projects stay out of the shot.
  await page.typeInto(".gns3-modal input", DEMO_PROJECT);
  await page.waitFor(`document.querySelectorAll(".gns3-project").length === 1`, "the filtered project list");
  await sleep(500);

  console.log("gns3");
  await page.clickEl(".gns3-project", DEMO_PROJECT);
  await page.waitFor(page.find(".react-flow__node", "Access1"), "the GNS3 project on the canvas");
  await sleep(4000);
  await page.setPanel("Toggle side panel", false);
  await fitView(page);
  // Fit view ignores the GNS3 sync bar; nudge the Topology out from under it.
  await page.clickEl(".react-flow__controls-zoomout");
  await sleep(400);
  await page.dragPane(0, 40);
  await page.capture("gns3", { clip: [".canvas-host"] });
  // A started VyOS Node: run state, start/stop, and how its OS was detected.
  await page.mouseClick(".react-flow__node", "Core1", -20);
  await sleep(1500);
  await page.capture("gns3-node", { clip: [".inspector .inspector-header", ".inspector .gns3-node-info"] });
}

mkdirSync(OUT_DIR, { recursive: true });
const withGns3 = process.argv.includes("--gns3");

console.log("Simulator scenes");
await withApp(simulatorScenes);

if (withGns3) {
  console.log("GNS3 scenes");
  const cfg = gns3Config();
  const finish = await prepareDemoProject(gns3Api(cfg));
  const unforward = await forwardGns3(cfg);
  try {
    await withApp((cdp, page) => gns3Scenes(cdp, page, cfg));
  } finally {
    await unforward();
    await finish();
  }
}
console.log(`Done. Review the images in ${join("site", "src", "assets", "screenshots")} before committing.`);

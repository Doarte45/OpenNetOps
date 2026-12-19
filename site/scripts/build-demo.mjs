#!/usr/bin/env node
// Build the app's web demo (app/demo/, app/vite.demo.config.ts) into
// public/demo/, served as the site's /demo/ page that the hero's "Try it
// live" links to. The hero screenshots go with it, for the note narrow
// screens get instead of the app. Needs app/'s node_modules (npm ci in app/).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "../../app");
const out = resolve(here, "../public/demo");
const vite = join(app, "node_modules", "vite", "bin", "vite.js");
if (!existsSync(vite)) {
  console.error("app/node_modules is missing: run npm ci in app/ (the site embeds the app's web demo).");
  process.exit(1);
}
execFileSync(process.execPath, [vite, "build", "-c", "vite.demo.config.ts", "--outDir", out, "--emptyOutDir", "--logLevel", "warn"], {
  cwd: app,
  stdio: "inherit",
});
for (const theme of ["dark", "light"]) {
  copyFileSync(resolve(here, `../src/assets/screenshots/hero-${theme}.webp`), join(out, `hero-${theme}.webp`));
}
console.log(`demo: built into ${out}`);

// Run one of the quality tools (eslint, depcruise) from tools/quality,
// installing them first if node_modules is missing or older than the lock.
// Cross-platform so npm scripts work on Windows too.
//
//   node tools/quality/run.mjs <eslint|depcruise> [args...]   (cwd is kept)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const BINS = {
  eslint: "node_modules/eslint/bin/eslint.js",
  depcruise: "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs",
};

export function ensureInstalled() {
  const lock = readFileSync(join(here, "package-lock.json"));
  const want = createHash("sha256").update(lock).digest("hex");
  const stamp = join(here, "node_modules", ".lock-hash");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === want) return;
  console.error("tools/quality: installing lint tools (npm ci)...");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const r = spawnSync(npm, ["ci", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: here,
    stdio: ["ignore", "ignore", "inherit"],
    shell: process.platform === "win32",
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
  writeFileSync(stamp, want);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tool, ...args] = process.argv.slice(2);
  if (!BINS[tool]) {
    console.error(`usage: run.mjs <${Object.keys(BINS).join("|")}> [args...]`);
    process.exit(64);
  }
  ensureInstalled();
  const r = spawnSync(process.execPath, [join(here, BINS[tool]), ...args], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

// Import-boundary ratchet for app/src (rules in dependency-cruiser.cjs).
// Run from app/ via `npm run deps` / `npm run deps:baseline`.
//
//   node ../tools/quality/deps.mjs              fail on violations not in the baseline;
//                                               note baseline entries that are gone
//   node ../tools/quality/deps.mjs --baseline   rewrite the baseline (shrink it only)
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureInstalled } from "./run.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BIN = join(here, "node_modules/dependency-cruiser/bin/dependency-cruiser.mjs");
const CONFIG = join(here, "dependency-cruiser.cjs");
const KNOWN = "dependency-cruiser-known-violations.json"; // relative to app/

function cruise(args, stdio = "inherit") {
  return spawnSync(process.execPath, [BIN, "src", "--config", CONFIG, ...args], {
    stdio,
    encoding: "utf8",
  });
}

ensureInstalled();

if (process.argv.includes("--baseline")) {
  const before = existsSync(KNOWN) ? JSON.parse(readFileSync(KNOWN, "utf8")).length : 0;
  const r = cruise(["--output-type", "baseline", "--output-to", KNOWN]);
  if (r.status !== 0) process.exit(r.status ?? 1);
  const after = JSON.parse(readFileSync(KNOWN, "utf8")).length;
  console.log(`Baseline: ${before} -> ${after} known violations in app/${KNOWN}.`);
  if (after > before) {
    console.log("WARNING: the baseline grew. Only commit that if a reviewer agreed to the new dependency.");
  }
  process.exit(0);
}

const check = cruise(["--ignore-known", KNOWN, "--output-type", "err"]);
if (check.status !== 0) {
  console.log("New import-boundary violations (see rules in tools/quality/dependency-cruiser.cjs).");
  process.exit(check.status ?? 1);
}

// Notice baseline entries that no longer occur, so the baseline gets tightened.
const tmp = mkdtempSync(join(tmpdir(), "depcruise-"));
try {
  const out = join(tmp, "current.json");
  const r = cruise(["--output-type", "baseline", "--output-to", out], "pipe");
  if (r.status === 0) {
    const key = (v) => JSON.stringify([v.rule?.name, v.from, v.to, v.cycle?.map((c) => c.name ?? c)]);
    const current = new Set(JSON.parse(readFileSync(out, "utf8")).map(key));
    const stale = JSON.parse(readFileSync(KNOWN, "utf8")).filter((v) => !current.has(key(v)));
    if (stale.length) {
      console.log(`NOTE: ${stale.length} known import violation(s) are gone. Tighten the baseline: npm run deps:baseline (in app/)`);
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

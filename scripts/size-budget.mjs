// File size ratchet. Source files may not exceed LIMIT lines, except the
// files listed in .size-budget.json, which may shrink but never grow past
// their recorded count.
//
//   node scripts/size-budget.mjs            check (exit 1 on any violation)
//   node scripts/size-budget.mjs --tighten  lower budgets to current sizes and
//                                           drop entries for files now under
//                                           the limit or deleted; never raises
//
// Raising a budget is deliberately not automated: split the file instead.
// Renaming a budgeted file: move its entry to the new path, same number.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUDGET_FILE = join(ROOT, ".size-budget.json");
const SCOPES = ["app/src", "app/electron", "backend/opennetops_backend"];
const EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|css|py)$/;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__pycache__") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (EXTENSIONS.test(entry.name)) yield full;
  }
}

function countLines(file) {
  const text = readFileSync(file, "utf8");
  if (text.length === 0) return 0;
  const newlines = text.split("\n").length - 1;
  return text.endsWith("\n") ? newlines : newlines + 1;
}

function measure() {
  const sizes = new Map();
  for (const scope of SCOPES) {
    const dir = join(ROOT, scope);
    if (!existsSync(dir)) continue;
    for (const file of walk(dir)) {
      sizes.set(relative(ROOT, file).split(sep).join("/"), countLines(file));
    }
  }
  return sizes;
}

const budget = JSON.parse(readFileSync(BUDGET_FILE, "utf8"));
const limit = budget.limit;
const sizes = measure();

if (process.argv.includes("--tighten")) {
  const next = {};
  for (const [file, max] of Object.entries(budget.files)) {
    const now = sizes.get(file);
    if (now === undefined || now <= limit) continue;
    next[file] = Math.min(max, now);
  }
  const changed = JSON.stringify(next) !== JSON.stringify(budget.files);
  budget.files = next;
  writeFileSync(BUDGET_FILE, JSON.stringify(budget, null, 2) + "\n");
  console.log(changed ? "Lowered budgets in .size-budget.json; commit it." : "Budgets already tight.");
  process.exit(0);
}

const errors = [];
const notes = [];
for (const [file, lines] of [...sizes].sort()) {
  const max = budget.files[file];
  if (max === undefined) {
    if (lines > limit) {
      errors.push(`${file}: ${lines} lines, over the ${limit}-line limit for files without a budget. Split it.`);
    }
  } else if (lines > max) {
    errors.push(`${file}: ${lines} lines, over its budget of ${max} (+${lines - max}). Budgets only go down: move code out of it.`);
  } else if (lines < max) {
    notes.push(`${file} shrank ${max} -> ${lines}`);
  }
}
for (const file of Object.keys(budget.files)) {
  if (!sizes.has(file)) notes.push(`${file} is budgeted but no longer exists`);
}

for (const e of errors) console.log(e);
if (notes.length) {
  console.log(`NOTE: ${notes.length} budget(s) can be lowered (${notes.join("; ")}). Run: node scripts/size-budget.mjs --tighten`);
}
process.exit(errors.length ? 1 : 0);

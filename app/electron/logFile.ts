// Persistent log so packaged builds (which have no console) leave a trail:
// main's console output and the sidecar's stdout/stderr are appended to
// <dir>/main.log. Rotated when it grows past MAX_BYTES (checked at startup and
// every ROTATE_CHECK_EVERY writes), keeping a single main.old.log.
// Users attach this file to bug reports, so lines are passed through
// redactSecrets first: nothing is meant to log a secret, and this is the
// backstop for when something does.

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { format } from "node:util";

const MAX_BYTES = 5 * 1024 * 1024;
const ROTATE_CHECK_EVERY = 500;

let logPath: string | null = null;
let writesSinceCheck = 0;

function rotateIfLarge(path: string): void {
  if (existsSync(path) && statSync(path).size > MAX_BYTES) {
    renameSync(path, join(dirname(path), "main.old.log"));
  }
}

export function initLogFile(dir: string): void {
  mkdirSync(dir, { recursive: true });
  logPath = join(dir, "main.log");
  rotateIfLarge(logPath);
  for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      appendLog(format(...args));
    };
  }
}

const SECRET_PATTERNS: [RegExp, string][] = [
  // OpenRouter (and other sk-*) API keys.
  [/\bsk-[A-Za-z0-9_-]{2,}-[A-Za-z0-9_-]{16,}/g, "sk-[redacted]"],
  // Authorization headers.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [redacted]"],
  // JSON or key=value fields named like a secret, e.g. the sidecar's
  // announce line ({"token": ...}) or {"password": ...}.
  [
    /("?\b(?:token|control_token|api_key|apiKey|password|secret|enable_password)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi,
    "$1[redacted]",
  ],
];

/** Mask API keys, bearer/basic credentials and secret-named fields. */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((t, [re, to]) => t.replace(re, to), text);
}

export function appendLog(text: string): void {
  if (!logPath) return;
  const redacted = redactSecrets(text);
  const line = redacted.endsWith("\n") ? redacted : `${redacted}\n`;
  try {
    if (++writesSinceCheck >= ROTATE_CHECK_EVERY) {
      writesSinceCheck = 0;
      rotateIfLarge(logPath);
    }
    appendFileSync(logPath, `${new Date().toISOString()} ${line}`);
  } catch {
    // Logging must never take the app down (disk full, file locked, ...).
  }
}

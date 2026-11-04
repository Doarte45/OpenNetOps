// Persistent log so packaged builds (which have no console) leave a trail:
// main's console output and the sidecar's stdout/stderr are appended to
// <dir>/main.log. Rotated when it grows past MAX_BYTES (checked at startup and
// every ROTATE_CHECK_EVERY writes), keeping a single main.old.log.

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

export function appendLog(text: string): void {
  if (!logPath) return;
  const line = text.endsWith("\n") ? text : `${text}\n`;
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

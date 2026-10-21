// Persistent log so packaged builds (which have no console) leave a trail:
// main's console output and the sidecar's stdout/stderr are appended to
// <dir>/main.log. Rotated once at startup when it grows past MAX_BYTES, keeping
// a single main.old.log.

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { format } from "node:util";

const MAX_BYTES = 5 * 1024 * 1024;

let logPath: string | null = null;

export function initLogFile(dir: string): void {
  mkdirSync(dir, { recursive: true });
  logPath = join(dir, "main.log");
  if (existsSync(logPath) && statSync(logPath).size > MAX_BYTES) {
    renameSync(logPath, join(dir, "main.old.log"));
  }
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
    appendFileSync(logPath, `${new Date().toISOString()} ${line}`);
  } catch {
    // Logging must never take the app down (disk full, file locked, ...).
  }
}

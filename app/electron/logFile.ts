// Persistent log so packaged builds (which have no console) leave a trail:
// main's console output and the sidecar's stdout/stderr are appended to
// <dir>/main.log via a buffered WriteStream (so sidecar HTTP logs never block
// Electron's main event loop; error lines flush synchronously so crash trails
// aren't lost). Rotated when it grows past MAX_BYTES, keeping a single
// main.old.log. Users attach this file to bug reports, so lines are passed
// through redactSecrets first: nothing is meant to log a secret, and this is
// the backstop for when something does.

import { appendFileSync, createWriteStream, existsSync, mkdirSync, renameSync, statSync, type WriteStream } from "node:fs";
import { dirname, join } from "node:path";
import { format } from "node:util";

const MAX_BYTES = 5 * 1024 * 1024;

let logPath: string | null = null;
let stream: WriteStream | null = null;
let writtenBytes = 0;

function openStream(path: string): WriteStream {
  const s = createWriteStream(path, { flags: "a", encoding: "utf-8" });
  s.on("error", () => {
    // Logging must never take the app down (disk full, file locked, ...).
  });
  return s;
}

/** Rotate `path` when its on-disk size exceeds MAX_BYTES. Returns true only
 *  when the file was actually rotated (and the previous stream ended). */
function rotateIfLarge(path: string): boolean {
  if (!existsSync(path)) {
    writtenBytes = 0;
    return false;
  }
  const size = statSync(path).size;
  if (size > MAX_BYTES) {
    stream?.end();
    stream = null;
    renameSync(path, join(dirname(path), "main.old.log"));
    writtenBytes = 0;
    return true;
  }
  writtenBytes = size;
  return false;
}

export function initLogFile(dir: string): void {
  mkdirSync(dir, { recursive: true });
  logPath = join(dir, "main.log");
  rotateIfLarge(logPath);
  stream = openStream(logPath);
  process.once("exit", () => {
    stream?.end();
    stream = null;
  });
  for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    const sync = level === "error";
    console[level] = (...args: unknown[]) => {
      original(...args);
      appendLog(format(...args), sync);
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

export function appendLog(text: string, sync = false): void {
  if (!logPath) return;
  const redacted = redactSecrets(text);
  const line = redacted.endsWith("\n") ? redacted : `${redacted}\n`;
  const entry = `${new Date().toISOString()} ${line}`;
  const bytes = Buffer.byteLength(entry);
  try {
    if (writtenBytes > MAX_BYTES && rotateIfLarge(logPath)) {
      stream = openStream(logPath);
    }
    if (sync) {
      // Write error lines synchronously so crash trails are never lost in buffers.
      appendFileSync(logPath, entry, "utf-8");
    } else {
      if (!stream) stream = openStream(logPath);
      stream.write(entry);
    }
    writtenBytes += bytes;
  } catch {
    // Logging must never take the app down (disk full, file locked, ...).
  }
}

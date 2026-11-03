// Locating the user's own Claude Code install.
//
// OpenNetOps doesn't ship the Claude Code binary: the Agent SDK drives
// whichever `claude` the user installed and signed in to themselves. This
// module finds it (a path the user picked, then PATH, then the installers'
// default locations) and checks that it runs.

import { app } from "electron";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** The Claude Code version the Agent SDK in package.json was built against
 *  (its manifest.json). Older installs may lack options the harness uses. */
export const TESTED_CLAUDE_CODE_VERSION = "2.1.317";

export const CLAUDE_CODE_INSTALL_URL = "https://code.claude.com/docs/en/setup";

export type ClaudeCliStatus =
  | {
      state: "ok";
      path: string;
      version: string;
      /** Where the path came from. */
      source: "configured" | "path" | "default";
      /** True when the install is older than TESTED_CLAUDE_CODE_VERSION. */
      outdated: boolean;
    }
  | { state: "missing"; searched: string[] }
  | { state: "invalid"; path: string; source: "configured" | "path" | "default"; error: string };

const exe = process.platform === "win32" ? "claude.exe" : "claude";

function configFilePath(): string {
  return join(app.getPath("userData"), "claude-cli.json");
}

export function readConfiguredPath(): string | null {
  try {
    const p = configFilePath();
    if (!existsSync(p)) return null;
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as { path?: unknown };
    return typeof parsed.path === "string" && parsed.path.trim() ? parsed.path : null;
  } catch (e) {
    console.warn("[claude] failed to read claude-cli.json:", e);
    return null;
  }
}

export function writeConfiguredPath(path: string | null): void {
  const p = configFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(path ? { path } : {}, null, 2), "utf-8");
  renameSync(tmp, p);
  cached = null;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Default install locations. These matter on macOS especially, where an app
 *  launched from Finder doesn't see the shell's PATH. */
function defaultLocations(): string[] {
  const home = homedir();
  const locations = [join(home, ".local", "bin", exe), join(home, ".claude", "local", exe)];
  if (process.platform === "darwin") locations.push("/opt/homebrew/bin/claude", "/usr/local/bin/claude");
  if (process.platform === "linux") locations.push("/usr/local/bin/claude", "/usr/bin/claude");
  return locations;
}

function pathLocations(): string[] {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, exe));
}

/** "2.1.317 (Claude Code)" → "2.1.317". */
function parseVersion(out: string): string | null {
  const m = /(\d+\.\d+\.\d+)\s*\(Claude Code\)/.exec(out);
  return m ? m[1]! : null;
}

function olderThan(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  }
  return false;
}

function runVersion(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(path, ["--version"], { timeout: 15_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(err);
      const version = parseVersion(`${stdout}\n${stderr}`);
      if (version) resolve(version);
      else reject(new Error(`unexpected --version output: ${stdout.trim() || stderr.trim()}`));
    });
  });
}

let cached: ClaudeCliStatus | null = null;

/** Find and check the Claude Code executable. Cached until `force` or a new
 *  configured path; a missing/broken result is rechecked on each call. */
export async function claudeCliStatus(force = false): Promise<ClaudeCliStatus> {
  if (!force && cached?.state === "ok") return cached;
  const configured = readConfiguredPath();
  const candidates: Array<{ path: string; source: "configured" | "path" | "default" }> = [];
  if (configured) candidates.push({ path: configured, source: "configured" });
  for (const p of pathLocations()) candidates.push({ path: p, source: "path" });
  for (const p of defaultLocations()) candidates.push({ path: p, source: "default" });

  // A configured path is used even when broken: the user chose it, so say
  // what's wrong with it rather than silently picking another install.
  const found = configured
    ? candidates[0]!
    : candidates.find((c) => isFile(c.path));
  if (!found) {
    cached = { state: "missing", searched: [...new Set(candidates.map((c) => c.path))] };
    return cached;
  }
  try {
    const version = await runVersion(found.path);
    cached = {
      state: "ok",
      path: found.path,
      version,
      source: found.source,
      outdated: olderThan(version, TESTED_CLAUDE_CODE_VERSION),
    };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    cached = {
      state: "invalid",
      path: found.path,
      source: found.source,
      error:
        code === "ENOENT"
          ? "File not found."
          : code === "EACCES"
            ? "Not executable (permission denied)."
            : e instanceof Error
              ? e.message
              : String(e),
    };
  }
  return cached;
}

/** The executable to hand the SDK, or an error explaining why there isn't one. */
export async function requireClaudeCli(): Promise<string> {
  const status = await claudeCliStatus();
  if (status.state === "ok") return status.path;
  if (status.state === "missing") {
    throw new Error(`Claude Code isn't installed (or couldn't be found). Install it from ${CLAUDE_CODE_INSTALL_URL}.`);
  }
  throw new Error(`Claude Code at ${status.path} didn't run: ${status.error}`);
}

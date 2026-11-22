// Locating the user's own Antigravity CLI (`agy`) install.
//
// Like Claude Code and Codex, Antigravity isn't shipped with OpenNetOps: the
// Antigravity harness runs whichever `agy` the user installed and signed in to
// themselves (their Google account). This module finds it (a path the user
// picked, then PATH, then the installer's default locations) and checks that
// it runs.

import { app } from "electron";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** The agy version the harness was built and tested against. Its isolation
 *  (a workspace PreToolUse hook; see antigravityHarness.ts) was verified on
 *  this version, so others get a warning. */
export const TESTED_AGY_VERSION = "1.5.14";

export const AGY_INSTALL_URL = "https://antigravity.google/docs/cli";

type Source = "configured" | "path" | "default";

export type AgyCliStatus =
  | { state: "ok"; path: string; version: string; source: Source; outdated: boolean }
  | { state: "missing"; searched: string[] }
  | { state: "invalid"; path: string; source: Source; error: string };

const isWindows = process.platform === "win32";
const exe = isWindows ? "agy.exe" : "agy";

function configFilePath(): string {
  return join(app.getPath("userData"), "antigravity-cli.json");
}

export function readConfiguredPath(): string | null {
  try {
    const p = configFilePath();
    if (!existsSync(p)) return null;
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as { path?: unknown };
    return typeof parsed.path === "string" && parsed.path.trim() ? parsed.path : null;
  } catch (e) {
    console.warn("[antigravity] failed to read antigravity-cli.json:", e);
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

/** Default install locations; on macOS a Finder-launched app doesn't see the
 *  shell's PATH, so these matter there especially. */
function defaultLocations(): string[] {
  const home = homedir();
  const locations = [join(home, ".local", "bin", exe)];
  if (process.platform === "darwin") locations.push("/opt/homebrew/bin/agy", "/usr/local/bin/agy");
  if (process.platform === "linux") locations.push("/usr/local/bin/agy", "/usr/bin/agy");
  if (isWindows && process.env.LOCALAPPDATA) {
    locations.push(join(process.env.LOCALAPPDATA, "Programs", "agy", exe));
  }
  return locations;
}

function pathLocations(): string[] {
  return (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, exe));
}

/** `agy --version` prints the bare version ("1.5.14"). */
export function parseVersion(out: string): string | null {
  const m = /(?:^|\s|v)(\d+\.\d+\.\d+)\b/.exec(out.trim());
  return m ? m[1]! : null;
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

let cached: AgyCliStatus | null = null;

/** Find and check the agy executable. Cached until `force` or a new
 *  configured path; a missing/broken result is rechecked on each call. */
export async function agyCliStatus(force = false): Promise<AgyCliStatus> {
  if (!force && cached?.state === "ok") return cached;
  const configured = readConfiguredPath();
  const candidates: Array<{ path: string; source: Source }> = [];
  if (configured) candidates.push({ path: configured, source: "configured" });
  for (const p of pathLocations()) candidates.push({ path: p, source: "path" });
  for (const p of defaultLocations()) candidates.push({ path: p, source: "default" });

  // A configured path is used even when broken: say what's wrong with the
  // user's choice rather than silently picking another install.
  const found = configured ? candidates[0]! : candidates.find((c) => isFile(c.path));
  if (!found) {
    cached = { state: "missing", searched: [...new Set(candidates.map((c) => c.path))] };
    return cached;
  }
  try {
    const version = await runVersion(found.path);
    // A newer agy is flagged too: OpenNetOps' isolation depends on how agy
    // treats workspace hooks, which was verified on TESTED_AGY_VERSION only.
    cached = {
      state: "ok",
      path: found.path,
      version,
      source: found.source,
      outdated: version !== TESTED_AGY_VERSION,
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

/** The executable to run, or an error explaining why there isn't one. */
export async function requireAgyCli(): Promise<string> {
  const status = await agyCliStatus();
  if (status.state === "ok") return status.path;
  if (status.state === "missing") {
    throw new Error(`Antigravity CLI (agy) isn't installed (or couldn't be found). Install it from ${AGY_INSTALL_URL}.`);
  }
  throw new Error(`Antigravity CLI at ${status.path} didn't run: ${status.error}`);
}

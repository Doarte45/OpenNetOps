// Locating the user's own Codex CLI install.
//
// Like Claude Code, Codex isn't shipped with OpenNetOps: the Codex harness
// runs whichever `codex` the user installed and signed in to themselves
// (ChatGPT account or API key, stored under ~/.codex). This module finds it
// (a path the user picked, then PATH, then the installers' default
// locations) and checks that it runs.
//
// On Windows, `npm i -g @openai/codex` puts only npm's shims on PATH
// (codex.cmd, codex.ps1, codex), which launch bin/codex.js with Node, which in
// turn runs the native binary bundled under vendor/. Main never runs a shim
// through a shell, so a codex.cmd is resolved to that native binary
// (resolveNpmShim).

import { app } from "electron";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, join } from "node:path";

/** The Codex version the harness was built and tested against. The app-server
 *  protocol it speaks (dynamic tools in particular) is still experimental, so
 *  older installs may not support it. */
export const TESTED_CODEX_VERSION = "0.170.0";

export const CODEX_INSTALL_URL = "https://developers.openai.com/codex/cli";

type Source = "configured" | "path" | "default";

export type CodexCliStatus =
  | { state: "ok"; path: string; version: string; source: Source; outdated: boolean }
  | { state: "missing"; searched: string[] }
  | { state: "invalid"; path: string; source: Source; error: string };

const isWindows = process.platform === "win32";
const exe = isWindows ? "codex.exe" : "codex";
const npmShim = "codex.cmd";

function configFilePath(): string {
  return join(app.getPath("userData"), "codex-cli.json");
}

export function readConfiguredPath(): string | null {
  try {
    const p = configFilePath();
    if (!existsSync(p)) return null;
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as { path?: unknown };
    return typeof parsed.path === "string" && parsed.path.trim() ? parsed.path : null;
  } catch (e) {
    console.warn("[codex] failed to read codex-cli.json:", e);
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
  const locations = [join(home, ".local", "bin", exe), join(home, ".codex", "bin", exe)];
  if (process.platform === "darwin") locations.push("/opt/homebrew/bin/codex", "/usr/local/bin/codex");
  if (process.platform === "linux") locations.push("/usr/local/bin/codex", "/usr/bin/codex");
  if (isWindows && process.env.APPDATA) locations.push(join(process.env.APPDATA, "npm", npmShim));
  return locations;
}

function pathLocations(): string[] {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return dirs.flatMap((dir) => (isWindows ? [join(dir, exe), join(dir, npmShim)] : [join(dir, exe)]));
}

function isShim(path: string): boolean {
  return isWindows && extname(path).toLowerCase() === ".cmd";
}

export type ShimResolution = { ok: true; path: string } | { ok: false; error: string };

/** npm's codex.cmd → the native codex.exe the npm package bundles under
 *  node_modules/@openai/codex/vendor/<target-triple>/codex/. */
export function resolveNpmShim(shimPath: string): ShimResolution {
  const pkg = join(dirname(shimPath), "node_modules", "@openai", "codex");
  const vendor = join(pkg, "vendor");
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  let triples: string[] = [];
  try {
    triples = readdirSync(vendor);
  } catch {
    return {
      ok: false,
      error: `Couldn't find the Codex npm package next to ${shimPath}. Reinstall it with \`npm i -g @openai/codex\`.`,
    };
  }
  const ordered = [...triples.filter((t) => t.startsWith(arch)), ...triples.filter((t) => !t.startsWith(arch))];
  for (const t of ordered) {
    const candidate = join(vendor, t, "codex", "codex.exe");
    if (isFile(candidate)) return { ok: true, path: candidate };
  }
  return {
    ok: false,
    error: "This npm install of Codex has no native binary. Reinstall it with `npm i -g @openai/codex`.",
  };
}

/** What to store for a file picked in main's Locate… dialog. */
export function pathToStore(picked: string): string {
  if (!isShim(picked)) return picked;
  const r = resolveNpmShim(picked);
  return r.ok ? r.path : picked;
}

/** "codex-cli 0.170.0" → "0.170.0". */
export function parseVersion(out: string): string | null {
  const m = /codex(?:-cli)?\s+v?(\d+\.\d+\.\d+)/i.exec(out);
  return m ? m[1]! : null;
}

export function olderThan(a: string, b: string): boolean {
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

let cached: CodexCliStatus | null = null;

/** Find and check the Codex executable. Cached until `force` or a new
 *  configured path; a missing/broken result is rechecked on each call. */
export async function codexCliStatus(force = false): Promise<CodexCliStatus> {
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
  let runnable = found.path;
  if (isShim(found.path)) {
    const r = resolveNpmShim(found.path);
    if (!r.ok) {
      cached = { state: "invalid", path: found.path, source: found.source, error: r.error };
      return cached;
    }
    runnable = r.path;
  }
  try {
    const version = await runVersion(runnable);
    cached = {
      state: "ok",
      path: runnable,
      version,
      source: found.source,
      outdated: olderThan(version, TESTED_CODEX_VERSION),
    };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    cached = {
      state: "invalid",
      path: runnable,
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
export async function requireCodexCli(): Promise<string> {
  const status = await codexCliStatus();
  if (status.state === "ok") return status.path;
  if (status.state === "missing") {
    throw new Error(`Codex isn't installed (or couldn't be found). Install it from ${CODEX_INSTALL_URL}.`);
  }
  throw new Error(`Codex at ${status.path} didn't run: ${status.error}`);
}

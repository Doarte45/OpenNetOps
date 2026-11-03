// Locating the user's own Claude Code install.
//
// OpenNetOps doesn't ship the Claude Code binary: the Agent SDK drives
// whichever `claude` the user installed and signed in to themselves. This
// module finds it (a path the user picked, then PATH, then the installers'
// default locations) and checks that it runs.
//
// On Windows, `npm i -g @anthropic-ai/claude-code` puts no claude.exe on
// PATH, only npm's shims (claude.cmd, claude.ps1, claude). Those need a
// shell, and main never runs the stored path through one, so a claude.cmd is
// resolved to the binary it launches (resolveNpmShim), and that binary is
// what gets run and handed to the SDK.

import { app } from "electron";
import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";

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

const isWindows = process.platform === "win32";
const exe = isWindows ? "claude.exe" : "claude";
/** npm's Windows shim for a global install. */
const npmShim = "claude.cmd";

type Source = "configured" | "path" | "default";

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
  if (isWindows) for (const prefix of npmPrefixes()) locations.push(join(prefix, npmShim));
  return locations;
}

/** Where `npm i -g` puts its shims on Windows (the prefix directory itself).
 *  Read from npm's own settings rather than by running npm: npm.cmd would
 *  need a shell. */
function npmPrefixes(): string[] {
  const prefixes: string[] = [];
  const fromEnv = process.env.npm_config_prefix ?? process.env.NPM_CONFIG_PREFIX;
  if (fromEnv) prefixes.push(fromEnv);
  try {
    const npmrc = readFileSync(join(homedir(), ".npmrc"), "utf-8");
    const m = /^\s*prefix\s*=\s*(.+?)\s*$/m.exec(npmrc);
    if (m) prefixes.push(m[1]!.replace(/^["']|["']$/g, ""));
  } catch {
    // no user .npmrc
  }
  if (process.env.APPDATA) prefixes.push(join(process.env.APPDATA, "npm"));
  return [...new Set(prefixes)];
}

function pathLocations(): string[] {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return dirs.flatMap((dir) => (isWindows ? [join(dir, exe), join(dir, npmShim)] : [join(dir, exe)]));
}

function isShim(path: string): boolean {
  return isWindows && extname(path).toLowerCase() === ".cmd";
}

/** A real Windows executable starts with the "MZ" header. The npm package's
 *  bin/claude.exe is a text placeholder until its postinstall replaces it. */
function isNativeExe(path: string): boolean {
  try {
    const fd = openSync(path, "r");
    try {
      const head = Buffer.alloc(2);
      return readSync(fd, head, 0, 2, 0) === 2 && head.toString("latin1") === "MZ";
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

export type ShimResolution = { ok: true; path: string } | { ok: false; error: string };

const REINSTALL_HINT =
  "Reinstall it with `npm i -g @anthropic-ai/claude-code` (without --ignore-scripts or --omit=optional), " +
  `or use the native installer: ${CLAUDE_CODE_INSTALL_URL}.`;

/**
 * Resolve npm's claude.cmd to the binary it launches, without running it.
 *
 * The shim runs `"%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe" %*`,
 * %dp0% being the shim's directory. The package's postinstall replaces that
 * claude.exe placeholder with the native binary from its platform package
 * (@anthropic-ai/claude-code-win32-<arch>); if the postinstall didn't run,
 * the platform package's own claude.exe is used instead. Releases up to
 * 2.1.110 ran cli.js with node; those are reported, not run.
 */
export function resolveNpmShim(shimPath: string): ShimResolution {
  let text: string;
  try {
    if (statSync(shimPath).size > 64 * 1024) return { ok: false, error: "Not an npm shim (file too large)." };
    text = readFileSync(shimPath, "utf-8");
  } catch {
    return { ok: false, error: "File not found." };
  }
  // Quoted paths relative to the shim's directory: "%dp0%\…" (npm's
  // cmd-shim) or "%~dp0\…". Skip node.exe, which old shims ran the JS with.
  const targets = [...text.matchAll(/"%~?dp0%?\\?([^"%]+)"/gi)]
    .map((m) => resolve(dirname(shimPath), m[1]!))
    .filter((t) => /\.(exe|js|cjs|mjs)$/i.test(t) && basename(t).toLowerCase() !== "node.exe");
  const target = targets.at(-1);
  if (!target) {
    return { ok: false, error: "Couldn't tell what this .cmd file runs: it doesn't look like npm's Claude Code shim." };
  }
  if (!/\.exe$/i.test(target)) {
    return {
      ok: false,
      error:
        "This is an old npm install of Claude Code (2.1.110 or earlier) that runs a JavaScript file with Node, " +
        "which OpenNetOps doesn't support. Update it with `npm i -g @anthropic-ai/claude-code`, " +
        `or use the native installer: ${CLAUDE_CODE_INSTALL_URL}.`,
    };
  }
  if (isNativeExe(target)) return { ok: true, path: target };

  // The placeholder, or nothing: look for the platform package, nested in the
  // wrapper package or hoisted next to it.
  const binDir = dirname(target);
  const pkgRoot = basename(binDir).toLowerCase() === "bin" ? dirname(binDir) : binDir;
  const platformPkg = `claude-code-win32-${process.arch}`;
  const native = [
    join(pkgRoot, "node_modules", "@anthropic-ai", platformPkg, "claude.exe"),
    join(dirname(pkgRoot), platformPkg, "claude.exe"),
  ].find(isNativeExe);
  if (native) return { ok: true, path: native };
  return {
    ok: false,
    error: isFile(target)
      ? `This npm install of Claude Code is incomplete: its native binary wasn't installed. ${REINSTALL_HINT}`
      : `This shim runs ${target}, which doesn't exist. ${REINSTALL_HINT}`,
  };
}

/** What to store for a file picked in main's Locate… dialog: an npm shim is
 *  stored as the binary it launches. One that can't be resolved is stored as
 *  is, so the status says what's wrong with the user's choice. */
export function pathToStore(picked: string): string {
  if (!isShim(picked)) return picked;
  const r = resolveNpmShim(picked);
  return r.ok ? r.path : picked;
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
  const candidates: Array<{ path: string; source: Source }> = [];
  if (configured) candidates.push({ path: configured, source: "configured" });
  for (const p of pathLocations()) candidates.push({ path: p, source: "path" });
  for (const p of defaultLocations()) candidates.push({ path: p, source: "default" });

  // A configured path is used even when broken: the user chose it, so say
  // what's wrong with it rather than silently picking another install.
  // Otherwise the order is a terminal's: PATH first, and claude.exe before
  // claude.cmd in the same directory; then the native installer's default
  // locations before npm's.
  const found = configured
    ? candidates[0]!
    : candidates.find((c) => isFile(c.path));
  if (!found) {
    cached = { state: "missing", searched: [...new Set(candidates.map((c) => c.path))] };
    return cached;
  }
  // What actually runs, here and in the SDK: an npm shim's target binary.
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
      outdated: olderThan(version, TESTED_CLAUDE_CODE_VERSION),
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

/** The executable to hand the SDK, or an error explaining why there isn't one. */
export async function requireClaudeCli(): Promise<string> {
  const status = await claudeCliStatus();
  if (status.state === "ok") return status.path;
  if (status.state === "missing") {
    throw new Error(`Claude Code isn't installed (or couldn't be found). Install it from ${CLAUDE_CODE_INSTALL_URL}.`);
  }
  throw new Error(`Claude Code at ${status.path} didn't run: ${status.error}`);
}

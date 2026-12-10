// Locating the user's own install of a CLI harness's executable.
//
// OpenNetOps ships none of the CLIs: each CLI harness runs whichever one the
// user installed and signed in to themselves. A locator finds it (a path the
// user picked, then PATH, then the installers' default locations) and checks
// that it runs. Each harness's *Cli.ts describes its executable (CliSpec).
//
// On Windows, an npm global install puts only npm's shims on PATH (x.cmd,
// x.ps1, x). Those need a shell, and main never runs the stored path through
// one, so a harness that's installed through npm resolves its .cmd shim to
// the binary it launches, and that binary is what gets run.

import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, extname, join } from "node:path";
import type { CliSource, CliStatus } from "../src/types/api";
import type { CliHarness } from "../src/types/harness";
import { cliPathStore } from "./harnessStores";

export type ShimResolution = { ok: true; path: string } | { ok: false; error: string };

export interface CliSpec {
  /** Names the stored path (`<harness>-cli.json`) and tags log lines. */
  harness: CliHarness;
  /** Display name, as in "<name> at <path> didn't run". */
  name: string;
  /** Name in the not-installed error, when it differs from `name`. */
  installName?: string;
  installUrl: string;
  /** The executable's file name on this platform. */
  exe: string;
  /** npm's Windows shim (e.g. "claude.cmd"), looked for next to `exe` on
   *  PATH and resolved to the binary it launches. Ignored elsewhere. */
  npmShim?: { name: string; resolve(shimPath: string): ShimResolution };
  /** Installers' default locations. These matter on macOS especially, where
   *  an app launched from Finder doesn't see the shell's PATH. */
  defaultLocations(): string[];
  /** The version in `--version`'s output, or null if it isn't there. */
  parseVersion(out: string): string | null;
  /** Whether a working install should carry the `outdated` warning. */
  outdated(version: string): boolean;
  /** The version OpenNetOps was tested with, shown next to the found one. */
  testedVersion: string;
}

export interface CliLocator {
  /** Find and check the executable. Cached until `force` or a new configured
   *  path; a missing/broken result is rechecked on each call. */
  status(force?: boolean): Promise<CliStatus>;
  /** The executable to run, or an error explaining why there isn't one. */
  require(): Promise<string>;
  /** Store the path picked in main's own file dialog (null: auto-detect). */
  writeConfiguredPath(path: string | null): Promise<void>;
  /** What to store for a file picked in main's Locate… dialog: an npm shim is
   *  stored as the binary it launches. One that can't be resolved is stored
   *  as is, so the status says what's wrong with the user's choice. */
  pathToStore(picked: string): string;
}

const isWindows = process.platform === "win32";

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Whether version `a` is older than `b` (both "x.y.z"). */
export function olderThan(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  }
  return false;
}

function runVersion(path: string, parse: (out: string) => string | null): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(path, ["--version"], { timeout: 15_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(err);
      const version = parse(`${stdout}\n${stderr}`);
      if (version) resolve(version);
      else reject(new Error(`unexpected --version output: ${stdout.trim() || stderr.trim()}`));
    });
  });
}

function runError(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return "File not found.";
  if (code === "EACCES") return "Not executable (permission denied).";
  return e instanceof Error ? e.message : String(e);
}

export function cliLocator(spec: CliSpec): CliLocator {
  const configuredPath = cliPathStore(`${spec.harness}-cli.json`, spec.harness);
  const shim = isWindows ? spec.npmShim : undefined;
  let cached: CliStatus | null = null;

  const isShim = (path: string) => !!shim && extname(path).toLowerCase() === ".cmd";

  function pathLocations(): string[] {
    const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
    return dirs.flatMap((dir) => (shim ? [join(dir, spec.exe), join(dir, shim.name)] : [join(dir, spec.exe)]));
  }

  async function status(force = false): Promise<CliStatus> {
    if (!force && cached?.state === "ok") return cached;
    const configured = await configuredPath.read();
    const candidates: Array<{ path: string; source: CliSource }> = [];
    if (configured) candidates.push({ path: configured, source: "configured" });
    for (const p of pathLocations()) candidates.push({ path: p, source: "path" });
    for (const p of spec.defaultLocations()) candidates.push({ path: p, source: "default" });

    // A configured path is used even when broken: the user chose it, so say
    // what's wrong with it rather than silently picking another install.
    // Otherwise the order is a terminal's: PATH first, and x.exe before x.cmd
    // in the same directory; then the default locations in the spec's order.
    const found = configured ? candidates[0]! : candidates.find((c) => isFile(c.path));
    if (!found) {
      cached = { state: "missing", searched: [...new Set(candidates.map((c) => c.path))] };
      return cached;
    }
    // What actually runs, here and in the harness: an npm shim's target.
    let runnable = found.path;
    if (shim && isShim(found.path)) {
      const r = shim.resolve(found.path);
      if (!r.ok) {
        cached = { state: "invalid", path: found.path, source: found.source, error: r.error };
        return cached;
      }
      runnable = r.path;
    }
    try {
      const version = await runVersion(runnable, spec.parseVersion);
      cached = {
        state: "ok",
        path: runnable,
        version,
        tested: spec.testedVersion,
        source: found.source,
        outdated: spec.outdated(version),
      };
    } catch (e) {
      cached = { state: "invalid", path: runnable, source: found.source, error: runError(e) };
    }
    return cached;
  }

  return {
    status,
    async require() {
      const s = await status();
      if (s.state === "ok") return s.path;
      if (s.state === "missing") {
        throw new Error(
          `${spec.installName ?? spec.name} isn't installed (or couldn't be found). Install it from ${spec.installUrl}.`,
        );
      }
      throw new Error(`${spec.name} at ${s.path} didn't run: ${s.error}`);
    },
    async writeConfiguredPath(path) {
      await configuredPath.write(path);
      cached = null;
    },
    pathToStore(picked) {
      if (!shim || !isShim(picked)) return picked;
      const r = shim.resolve(picked);
      return r.ok ? r.path : picked;
    },
  };
}

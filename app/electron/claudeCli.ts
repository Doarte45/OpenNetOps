// Locating the user's own Claude Code install.
//
// OpenNetOps doesn't ship the Claude Code binary: the Agent SDK drives
// whichever `claude` the user installed and signed in to themselves. This
// module says where it's installed and how it reports its version;
// cliLocator.ts finds it and checks that it runs.
//
// On Windows, `npm i -g @anthropic-ai/claude-code` puts no claude.exe on
// PATH, only npm's shims (claude.cmd, claude.ps1, claude). Those need a
// shell, and main never runs the stored path through one, so a claude.cmd is
// resolved to the binary it launches (resolveNpmShim), and that binary is
// what gets run and handed to the SDK.

import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { cliLocator, isFile, olderThan, type ShimResolution } from "./cliLocator";

/** The Claude Code version the Agent SDK in package.json was built against
 *  (its manifest.json). Older installs may lack options the harness uses. */
export const TESTED_CLAUDE_CODE_VERSION = "2.1.317";

export const CLAUDE_CODE_INSTALL_URL = "https://code.claude.com/docs/en/setup";

const isWindows = process.platform === "win32";
const exe = isWindows ? "claude.exe" : "claude";

/** Default install locations, then (on Windows) npm's global shims. */
function defaultLocations(): string[] {
  const home = homedir();
  const locations = [join(home, ".local", "bin", exe), join(home, ".claude", "local", exe)];
  if (process.platform === "darwin") locations.push("/opt/homebrew/bin/claude", "/usr/local/bin/claude");
  if (process.platform === "linux") locations.push("/usr/local/bin/claude", "/usr/bin/claude");
  if (isWindows) for (const prefix of npmPrefixes()) locations.push(join(prefix, "claude.cmd"));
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

/** "2.1.317 (Claude Code)" → "2.1.317". */
function parseVersion(out: string): string | null {
  const m = /(\d+\.\d+\.\d+)\s*\(Claude Code\)/.exec(out);
  return m ? m[1]! : null;
}

export const claudeCli = cliLocator({
  harness: "claude",
  name: "Claude Code",
  installUrl: CLAUDE_CODE_INSTALL_URL,
  exe,
  npmShim: { name: "claude.cmd", resolve: resolveNpmShim },
  defaultLocations,
  parseVersion,
  outdated: (version) => olderThan(version, TESTED_CLAUDE_CODE_VERSION),
  testedVersion: TESTED_CLAUDE_CODE_VERSION,
});

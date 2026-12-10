// Locating the user's own Codex CLI install.
//
// Like Claude Code, Codex isn't shipped with OpenNetOps: the Codex harness
// runs whichever `codex` the user installed and signed in to themselves
// (ChatGPT account or API key, stored under ~/.codex). This module says
// where it's installed and how it reports its version; cliLocator.ts finds
// it and checks that it runs.
//
// On Windows, `npm i -g @openai/codex` puts only npm's shims on PATH
// (codex.cmd, codex.ps1, codex), which launch bin/codex.js with Node, which in
// turn runs the native binary bundled under vendor/. Main never runs a shim
// through a shell, so a codex.cmd is resolved to that native binary
// (resolveNpmShim).

import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { cliLocator, isFile, olderThan, type ShimResolution } from "./cliLocator";

/** The Codex version the harness was built and tested against. The app-server
 *  protocol it speaks (dynamic tools in particular) is still experimental, so
 *  older installs may not support it. */
export const TESTED_CODEX_VERSION = "0.170.0";

export const CODEX_INSTALL_URL = "https://developers.openai.com/codex/cli";

const isWindows = process.platform === "win32";
const exe = isWindows ? "codex.exe" : "codex";
const npmShim = "codex.cmd";

function defaultLocations(): string[] {
  const home = homedir();
  const locations = [join(home, ".local", "bin", exe), join(home, ".codex", "bin", exe)];
  if (process.platform === "darwin") locations.push("/opt/homebrew/bin/codex", "/usr/local/bin/codex");
  if (process.platform === "linux") locations.push("/usr/local/bin/codex", "/usr/bin/codex");
  if (isWindows && process.env.APPDATA) locations.push(join(process.env.APPDATA, "npm", npmShim));
  return locations;
}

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

/** "codex-cli 0.170.0" → "0.170.0". */
export function parseVersion(out: string): string | null {
  const m = /codex(?:-cli)?\s+v?(\d+\.\d+\.\d+)/i.exec(out);
  return m ? m[1]! : null;
}

export const codexCli = cliLocator({
  harness: "codex",
  name: "Codex",
  installUrl: CODEX_INSTALL_URL,
  exe,
  npmShim: { name: npmShim, resolve: resolveNpmShim },
  defaultLocations,
  parseVersion,
  outdated: (version) => olderThan(version, TESTED_CODEX_VERSION),
  testedVersion: TESTED_CODEX_VERSION,
});

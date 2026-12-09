// Locating the user's own Antigravity CLI (`agy`) install.
//
// Like Claude Code and Codex, Antigravity isn't shipped with OpenNetOps: the
// Antigravity harness runs whichever `agy` the user installed and signed in to
// themselves (their Google account). This module says where it's installed
// and how it reports its version; cliLocator.ts finds it and checks that it
// runs.

import { homedir } from "node:os";
import { join } from "node:path";
import { cliLocator } from "./cliLocator";

/** The agy version the harness was built and tested against. Its isolation
 *  (a workspace PreToolUse hook; see antigravityHarness.ts) was verified on
 *  this version, so others get a warning. */
export const TESTED_AGY_VERSION = "1.5.14";

export const AGY_INSTALL_URL = "https://antigravity.google/docs/cli";

const isWindows = process.platform === "win32";
const exe = isWindows ? "agy.exe" : "agy";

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

/** `agy --version` prints the bare version ("1.5.14"). */
export function parseVersion(out: string): string | null {
  const m = /(?:^|\s|v)(\d+\.\d+\.\d+)\b/.exec(out.trim());
  return m ? m[1]! : null;
}

export const agyCli = cliLocator({
  harness: "antigravity",
  name: "Antigravity CLI",
  installName: "Antigravity CLI (agy)",
  installUrl: AGY_INSTALL_URL,
  exe,
  defaultLocations,
  parseVersion,
  // A newer agy is flagged too: OpenNetOps' isolation depends on how agy
  // treats workspace hooks, which was verified on TESTED_AGY_VERSION only.
  outdated: (version) => version !== TESTED_AGY_VERSION,
  testedVersion: TESTED_AGY_VERSION,
});

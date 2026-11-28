// Antigravity's isolation: a private GEMINI_HOME profile and workspace, the
// PreToolUse hook gate that denies every tool but ours, the BROWSER helper
// that hands main agy's sign-in URL, and agy's environment. See
// antigravityHarness.ts for why.

import { app } from "electron";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Params } from "../src/lib/wire";
import { TOOL_PREFIX } from "./antigravityTypes";

/** Variables that would switch agy to another account or auth method, or
 *  that OpenNetOps sets itself (as T3 Code strips them). */
const REMOVED_ENV = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
  "BROWSER",
  "ELECTRON_RUN_AS_NODE",
]);

/** Printed by the BROWSER helper in front of the sign-in URL agy asks it to
 *  open; main opens the URL itself after checking it. */
const AUTH_URL_MARKER = "OPENNETOPS_AGY_AUTH_URL ";

interface Paths {
  root: string;
  /** GEMINI_HOME / --gemini-dir. */
  profile: string;
  /** cwd of every session. Holds only the hook config. */
  workspace: string;
  bin: string;
}

export function paths(): Paths {
  const root = join(app.getPath("userData"), "antigravity");
  return { root, profile: join(root, "profile"), workspace: join(root, "workspace"), bin: join(root, "bin") };
}

/** The gate agy runs before every tool call (PreToolUse hook). Allows only
 *  OpenNetOps' own MCP tools. */
export const GATE_SCRIPT = `// Written by OpenNetOps; rewritten on every start.
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  let name = "";
  try {
    name = String(JSON.parse(input).toolCall.name || "");
  } catch {}
  const ok = name.startsWith(${JSON.stringify(TOOL_PREFIX)});
  process.stdout.write(
    JSON.stringify(
      ok
        ? { decision: "allow" }
        : {
            decision: "deny",
            reason: "OpenNetOps only allows its own tools (${TOOL_PREFIX}*). Built-in tools are turned off here.",
          },
    ),
  );
});
`;

/** agy calls $BROWSER with the Google sign-in URL. This helper hands it to
 *  main instead of opening a browser itself. */
const BROWSER_SCRIPT = `process.stderr.write(${JSON.stringify(AUTH_URL_MARKER)} + JSON.stringify(process.argv[2] || "") + "\\n", () => process.exit(0));\n`;

/** Quote one argument for the shell that runs a hook (sh -c, or cmd /c). */
export function shellQuote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `"${arg.replace(/"/g, '""')}"`;
  return `'${arg.replace(/'/g, `'"'"'`)}'`;
}

/** The hook command: the gate script on Electron's own binary running as
 *  Node, so OpenNetOps needs no separate Node install. */
export function hookCommand(execPath: string, script: string, platform: NodeJS.Platform = process.platform): string {
  const run = `${shellQuote(execPath, platform)} ${shellQuote(script, platform)}`;
  return platform === "win32" ? `set "ELECTRON_RUN_AS_NODE=1"&& ${run}` : `ELECTRON_RUN_AS_NODE=1 ${run}`;
}

export function hooksConfig(command: string): Params {
  return {
    "opennetops-gate": {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 15 }] }],
    },
  };
}

/** The BROWSER value agy expands (%s is the URL). It splits the list on
 *  ":" (";" on Windows), so the paths must not contain that character. */
export function browserCommand(execPath: string, script: string, platform: NodeJS.Platform = process.platform): string {
  const cmd = `${shellQuote(execPath, platform)} ${shellQuote(script, platform)} %s`;
  if (cmd.includes(platform === "win32" ? ";" : ":")) {
    throw new Error("OpenNetOps' install path can't be used for Antigravity's sign-in helper.");
  }
  return cmd;
}

/** True when an agy config file would add hooks or MCP servers (it's in our
 *  private profile, which OpenNetOps never writes them to). */
export function configAddsSomething(text: string, key: "hooks" | "mcpServers"): boolean {
  if (!text.trim()) return false;
  try {
    const parsed = JSON.parse(text) as Params;
    const inner = (key in parsed ? parsed[key] : parsed) as unknown;
    return !(inner && typeof inner === "object" && Object.keys(inner).length === 0);
  } catch {
    return true;
  }
}

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, "utf-8");
  renameSync(tmp, path);
}

/** Lay out the private profile and the workspace, and (re)write the hook
 *  gate. Fails closed if anything would bring tools in past the gate. */
export function prepareProfile(): { paths: Paths; browser: string } {
  const p = paths();
  const acp = join(p.profile, "antigravity-acp");
  const config = join(p.profile, "config");
  for (const dir of [p.root, p.profile, acp, config, p.workspace, join(p.workspace, ".agents"), p.bin]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== "win32") chmodSync(p.root, 0o700);

  writeAtomic(join(acp, "settings.json"), JSON.stringify({ auth: { type: "oauth-personal" } }, null, 2));
  // agy enables its built-in swarm plugin in every new profile; its tools
  // would be denied by the gate anyway.
  writeAtomic(join(config, "config.json"), JSON.stringify({ plugins: { swarm: { enabled: false } } }, null, 2));
  for (const [file, key] of [
    ["hooks.json", "hooks"],
    ["mcp_config.json", "mcpServers"],
  ] as const) {
    const f = join(config, file);
    if (existsSync(f) && configAddsSomething(readFileSync(f, "utf-8"), key)) {
      throw new Error(`OpenNetOps' Antigravity profile has an unexpected ${f}. Remove it to use Antigravity here.`);
    }
  }

  const gate = join(p.bin, "gate.cjs");
  const browserScript = join(p.bin, "browser.cjs");
  writeAtomic(gate, GATE_SCRIPT);
  writeAtomic(browserScript, BROWSER_SCRIPT);
  const hooksFile = join(p.workspace, ".agents", "hooks.json");
  const hooks = JSON.stringify(hooksConfig(hookCommand(process.execPath, gate)), null, 2);
  writeAtomic(hooksFile, hooks);
  if (readFileSync(hooksFile, "utf-8") !== hooks || !statSync(gate).isFile()) {
    throw new Error("Couldn't install OpenNetOps' Antigravity tool gate.");
  }
  return { paths: p, browser: browserCommand(process.execPath, browserScript) };
}

export function agyEnv(profile: string, browser: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!REMOVED_ENV.has(k.toUpperCase())) env[k] = v;
  return {
    ...env,
    GEMINI_HOME: profile,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    BROWSER: browser,
    // For the hook and BROWSER helpers, which run on Electron's binary.
    ELECTRON_RUN_AS_NODE: "1",
  };
}

/** A sign-in URL from the BROWSER helper, if it's Google's OAuth page. */
export function parseAuthUrl(line: string): string | null {
  const i = line.indexOf(AUTH_URL_MARKER);
  if (i < 0) return null;
  try {
    const url = new URL(JSON.parse(line.slice(i + AUTH_URL_MARKER.length)) as string);
    return url.protocol === "https:" && url.hostname === "accounts.google.com" ? url.toString() : null;
  } catch {
    return null;
  }
}

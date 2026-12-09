// Isolation for the Codex harness: the flags that keep the user's ~/.codex
// setup (shell and file tools, plugins, apps, MCP servers, browser/computer
// use, skills, memories, AGENTS.md) out of OpenNetOps' app-server, and the
// empty folder it runs in. See codexHarness.ts for why.

import { app } from "electron";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** Features that would add tools or context OpenNetOps doesn't want. Set as
 *  `-c features.<name>=false` rather than `--disable <name>`: an unknown
 *  feature (renamed or removed in another Codex version) is then a warning,
 *  not a startup error. */
const DISABLED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "shell_snapshot",
  "apps",
  "plugins",
  "remote_plugin",
  "hooks",
  "image_generation",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "browser_annotation_api",
  "computer_use",
  "in_app_browser",
  "in_app_chat",
  "in_app_local_automation",
  "in_app_voice",
  "in_app_dictation",
  "goals",
  "memories",
  "multi_agent",
  "multi_agent_v2",
  "collaboration_modes",
  "skill_search",
  "skill_mcp_dependency_install",
  "tool_suggest",
  "sleep_tool",
  "mentions_v2",
  "deferred_tool_world_state",
  "incremental_tools",
  "incremental_tools_legacy",
  "incremental_tools_legacy_gcp",
  "tool_call_mcp_elicitation",
];

/** Folder Codex runs in. Nothing in it is read: the agent gets no file
 *  tools, and an empty cwd means no project AGENTS.md either. */
export function workspaceDir(): string {
  const dir = join(app.getPath("userData"), "codex-workspace");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Names of the MCP servers the user's Codex config would start. Throws
 *  when that can't be read: without the list, none of them could be switched
 *  off, and they would hand the model tools outside OpenNetOps' approvals. */
function configuredMcpServers(cli: string): Promise<string[]> {
  const unreadable = (why: string) =>
    new Error(
      `OpenNetOps couldn't read Codex's MCP server list (${why}), so it can't switch those servers off for its threads. ` +
        "Check that `codex mcp list --json` works, then try again.",
    );
  return new Promise((resolve, reject) => {
    execFile(cli, ["mcp", "list", "--json"], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      if (err) {
        console.warn("[codex] mcp list failed:", err.message);
        return reject(unreadable("`codex mcp list` failed"));
      }
      let list: unknown;
      try {
        list = JSON.parse(stdout);
      } catch {
        return reject(unreadable("its output wasn't JSON"));
      }
      if (!Array.isArray(list)) return reject(unreadable("its output wasn't a list"));
      const names: string[] = [];
      for (const s of list as unknown[]) {
        const name = typeof s === "object" && s !== null ? (s as { name?: unknown }).name : undefined;
        if (typeof name !== "string") return reject(unreadable("a server had no name"));
        names.push(name);
      }
      resolve(names);
    });
  });
}

/** The `-c` override that replaces MCP server `name` with a disabled stub.
 *  Only setting `enabled=false` isn't enough: for a server a plugin defines,
 *  that creates an entry with no transport, which Codex rejects at startup.
 *  The name must be a bare TOML key: Codex's `-c` takes quotes in a dotted
 *  path literally, so `mcp_servers."x"` would add a server named `"x"` and
 *  leave `x` running. Null when the name can't be written as one. */
export function mcpDisableArg(name: string): string | null {
  return /^[A-Za-z0-9_-]+$/.test(name) ? `mcp_servers.${name}={command="true",enabled=false}` : null;
}

export async function isolationArgs(cli: string): Promise<string[]> {
  const args: string[] = [];
  for (const f of DISABLED_FEATURES) args.push("-c", `features.${f}=false`);
  for (const name of await configuredMcpServers(cli)) {
    const arg = mcpDisableArg(name);
    // Fail closed: a server that can't be turned off would hand the model
    // tools outside OpenNetOps' approvals.
    if (!arg) {
      throw new Error(
        `Codex has an MCP server named "${name}" that OpenNetOps can't switch off for its threads. ` +
          "Rename or remove it in ~/.codex/config.toml to use Codex here.",
      );
    }
    args.push("-c", arg);
  }
  args.push("-c", "project_doc_max_bytes=0", "-c", 'web_search="disabled"');
  return args;
}

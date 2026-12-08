// The agent harnesses a Thread can run on, shared by main and the renderer.
// Everything else about a harness lives in its registry entry:
// src/agent/harnessRegistry.ts (renderer) and electron/harnessRegistry.ts
// (main).

/** The harnesses that drive the user's own CLI install: Claude Code through
 *  the Claude Agent SDK, Codex through `codex app-server`, Antigravity
 *  through `agy acp`. Their order is the harness menu's. */
export const CLI_HARNESSES = ["claude", "codex", "antigravity"] as const;
export type CliHarness = (typeof CLI_HARNESSES)[number];

/** A CLI harness, or pi-agent-core over OpenRouter. */
export const AGENT_HARNESSES = [...CLI_HARNESSES, "pi"] as const;
export type AgentHarness = (typeof AGENT_HARNESSES)[number];

export function isAgentHarness(v: unknown): v is AgentHarness {
  return (AGENT_HARNESSES as readonly unknown[]).includes(v);
}

export function isCliHarness(v: unknown): v is CliHarness {
  return (CLI_HARNESSES as readonly unknown[]).includes(v);
}

/** The flag a CLI harness's agent stamps on the display messages its CLI has
 *  seen. Saved with the Thread's messages, so these names must never change. */
export const SYNCED_FLAG = {
  claude: "claudeSynced",
  codex: "codexSynced",
  antigravity: "agySynced",
} as const satisfies Record<CliHarness, string>;
export type SyncedFlag = (typeof SYNCED_FLAG)[CliHarness];

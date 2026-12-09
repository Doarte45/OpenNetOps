// The renderer half of the harness registry: one entry per harness with
// what the UI shows for it and, for a CLI harness, how to build its agent.
// Main's half is electron/harnessRegistry.ts. A harness's IPC is
// window.api[harness] (preload's cliHarnessApi), and its install status is
// in cliStatusStore.ts, both keyed by the same name.

import type { CliHarness } from "../types/harness";
import { AntigravityAgent } from "./antigravityAgent";
import { ClaudeAgent } from "./claudeAgent";
import { claudeBilledCost } from "./claudeStream";
import type { CliAgentOptions } from "./cliAgentBase";
import { CodexAgent } from "./codexAgent";

export interface HarnessInfo {
  /** Display name: the harness menu and chip, and the model picker. */
  label: string;
  /** Harness menu hint while the CLI's status isn't known. */
  hint: string;
  /** Short tag for the thread list and the harness chip, and its tooltip. */
  mark: string;
  markTitle: string;
}

export type CliAgent = ClaudeAgent | CodexAgent | AntigravityAgent;

export interface CliHarnessInfo extends HarnessInfo {
  createAgent(opts: CliAgentOptions): CliAgent;
  /** The thread's spend, for harnesses whose turns can be billed (Claude
   *  Code on an API key). Without it the plan covers usage: no spend shown. */
  billedCost?: (messages: unknown[]) => number;
  /** The user's CLI install, for the banner shown when it's missing. */
  cli: {
    name: string;
    /** "<Harness> threads", as the banner says. */
    threads: string;
    setupUrl: string;
    /** Command that signs in. */
    signIn: string;
    /** Command that updates the CLI. */
    update: string;
    /** What the CLI status's `outdated` flag means: older than the tested
     *  version, or any other version (Antigravity's isolation depends on
     *  behaviour verified on one version only). */
    versionCheck: "older" | "exact";
    /** A vendor note shown under the install hint. */
    vendorNote?: string;
  };
}

export const HARNESSES: { [H in CliHarness]: CliHarnessInfo } & { pi: HarnessInfo } = {
  claude: {
    label: "Claude Code",
    hint: "your Claude login",
    mark: "CC",
    markTitle: "Claude Code",
    createAgent: (opts) => new ClaudeAgent(opts),
    billedCost: claudeBilledCost,
    cli: {
      name: "Claude Code",
      threads: "Claude threads",
      setupUrl: "https://code.claude.com/docs/en/setup",
      signIn: "claude",
      update: "claude update",
      versionCheck: "older",
      vendorNote:
        "Claude Code is a product of Anthropic. OpenNetOps is not affiliated with or endorsed by Anthropic.",
    },
  },
  codex: {
    label: "Codex",
    hint: "your ChatGPT login",
    mark: "CX",
    markTitle: "Codex",
    createAgent: (opts) => new CodexAgent(opts),
    cli: {
      name: "Codex",
      threads: "Codex threads",
      setupUrl: "https://developers.openai.com/codex/cli",
      signIn: "codex login",
      update: "npm i -g @openai/codex@latest",
      versionCheck: "older",
    },
  },
  antigravity: {
    label: "Antigravity",
    hint: "your Google login",
    mark: "AG",
    markTitle: "Antigravity",
    createAgent: (opts) => new AntigravityAgent(opts),
    cli: {
      name: "Antigravity CLI",
      threads: "Antigravity threads",
      setupUrl: "https://antigravity.google/docs/cli",
      signIn: "agy",
      update: "agy update",
      versionCheck: "exact",
    },
  },
  pi: {
    label: "OpenRouter",
    hint: "pi agent · API key",
    mark: "OR",
    markTitle: "OpenRouter (pi agent)",
  },
};

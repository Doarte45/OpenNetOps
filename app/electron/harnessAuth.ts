// "Test connection" in Settings: whether each CLI harness's login works,
// checked only when the user asks (a check can take seconds, and Antigravity's
// may open Google sign-in).
//
// - Claude Code: `claude auth status --json`.
// - Codex: `codex login status`, then the isolation check every Codex thread
//   runs first (an MCP server OpenNetOps can't switch off blocks its threads).
// - Antigravity: start the shared `agy acp` process, which signs in to
//   OpenNetOps' private profile (antigravityServer.ts): it reuses the user's
//   login or opens Google sign-in once.

import { execFile } from "node:child_process";
import type { HarnessAuth } from "../src/types/api";
import type { CliHarness } from "../src/types/harness";
import { agyCli } from "./antigravityCli";
import { getServer as getAgyServer } from "./antigravityServer";
import { claudeCli } from "./claudeCli";
import { codexCli } from "./codexCli";
import { isolationArgs } from "./codexIsolation";

const TIMEOUT_MS = 20_000;

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the process couldn't run at all (not a non-zero exit). */
  spawnError?: string;
}

function run(cli: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(cli, args, { timeout: TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown; killed?: boolean }) | null;
      if (!e) return resolve({ code: 0, stdout, stderr });
      if (typeof e.code === "number") return resolve({ code: e.code, stdout, stderr });
      const spawnError = e.killed ? `timed out after ${TIMEOUT_MS / 1000}s` : e.message;
      resolve({ code: null, stdout, stderr, spawnError });
    });
  });
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** `claude auth status --json` → what the card shows. */
export function parseClaudeAuth(r: RunResult): HarnessAuth {
  if (r.spawnError) return { state: "error", detail: `claude auth status didn't run: ${r.spawnError}` };
  let status: Record<string, unknown>;
  try {
    status = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    const out = (r.stderr || r.stdout).trim();
    return { state: "error", detail: out || `claude auth status exited with code ${r.code}` };
  }
  if (status.loggedIn !== true) {
    return { state: "signedOut", detail: "Run `claude` in a terminal and sign in, then test again." };
  }
  const parts = [status.authMethod, status.subscriptionType, status.email].filter(
    (p): p is string => typeof p === "string" && p !== "",
  );
  return { state: "signedIn", detail: parts.join(" · ") || "Signed in" };
}

/** `codex login status` → what the card shows. It exits 0 when signed in. */
export function parseCodexAuth(r: RunResult): HarnessAuth {
  if (r.spawnError) return { state: "error", detail: `codex login status didn't run: ${r.spawnError}` };
  const out = `${r.stdout}\n${r.stderr}`.trim();
  if (r.code === 0) return { state: "signedIn", detail: out || "Signed in" };
  const said = (out || "Not signed in").replace(/[.\s]*$/, ".");
  return { state: "signedOut", detail: `${said} Run \`codex login\` in a terminal, then test again.` };
}

async function claudeAuth(): Promise<HarnessAuth> {
  return parseClaudeAuth(await run(await claudeCli.require(), ["auth", "status", "--json"]));
}

async function codexAuth(): Promise<HarnessAuth> {
  const cli = await codexCli.require();
  const auth = parseCodexAuth(await run(cli, ["login", "status"]));
  if (auth.state !== "signedIn") return auth;
  try {
    await isolationArgs(cli);
  } catch (e) {
    return { state: "error", detail: message(e) };
  }
  return auth;
}

async function antigravityAuth(): Promise<HarnessAuth> {
  await agyCli.require();
  await getAgyServer();
  return { state: "signedIn", detail: "Signed in to OpenNetOps' Antigravity profile" };
}

const CHECKS: Record<CliHarness, () => Promise<HarnessAuth>> = {
  claude: claudeAuth,
  codex: codexAuth,
  antigravity: antigravityAuth,
};

/** Check `harness`'s login. Never rejects: a failure is an "error" result. */
export async function harnessAuth(harness: CliHarness): Promise<HarnessAuth> {
  try {
    return await CHECKS[harness]();
  } catch (e) {
    return { state: "error", detail: message(e) };
  }
}

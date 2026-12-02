// The chat panel's harness UI: the harness chip and menu under the composer,
// the banner shown when a CLI harness's install is missing or outdated, and
// the per-harness usage shown in the stats.

import { useEffect } from "react";
import type { AgentHarness, ClaudeCliStatus } from "../types/api";
import { useAntigravityCli } from "./antigravityCliStore";
import { useChatSessions } from "./chatSessionStore";
import { claudeBilledCost } from "./claudeStream";
import { useClaudeCli } from "./claudeCliStore";
import { useCodexCli } from "./codexCliStore";
import { HarnessMark } from "./HarnessMark";
import { sessionUsage, type SessionUsage } from "./sessionUsage";
import { IconChevronDown } from "../ui/icons";

const HARNESSES: { id: AgentHarness; label: string; hint: string }[] = [
  { id: "claude", label: "Claude Code", hint: "your Claude login" },
  { id: "codex", label: "Codex", hint: "your ChatGPT login" },
  { id: "antigravity", label: "Antigravity", hint: "your Google login" },
  { id: "pi", label: "OpenRouter", hint: "pi agent · API key" },
];

/** The harnesses that run the user's own CLI install, and how to get one. */
type CliHarness = Exclude<AgentHarness, "pi">;
const CLI_INFO: Record<
  CliHarness,
  {
    store: typeof useClaudeCli | typeof useCodexCli | typeof useAntigravityCli;
    name: string;
    threads: string;
    setupUrl: string;
    signIn: string;
    update: string;
    /** What the CLI status's `outdated` flag means: older than the tested
     *  version, or any other version (Antigravity's isolation depends on
     *  behaviour verified on one version only). */
    versionCheck: "older" | "exact";
    /** A vendor note shown under the install hint. */
    vendorNote?: string;
  }
> = {
  claude: {
    store: useClaudeCli,
    name: "Claude Code",
    threads: "Claude threads",
    setupUrl: "https://code.claude.com/docs/en/setup",
    signIn: "claude",
    update: "claude update",
    versionCheck: "older",
    vendorNote:
      "Claude Code is a product of Anthropic. OpenNetOps is not affiliated with or endorsed by Anthropic.",
  },
  codex: {
    store: useCodexCli,
    name: "Codex",
    threads: "Codex threads",
    setupUrl: "https://developers.openai.com/codex/cli",
    signIn: "codex login",
    update: "npm i -g @openai/codex@latest",
    versionCheck: "older",
  },
  antigravity: {
    store: useAntigravityCli,
    name: "Antigravity CLI",
    threads: "Antigravity threads",
    setupUrl: "https://antigravity.google/docs/cli",
    signIn: "agy",
    update: "agy update",
    versionCheck: "exact",
  },
};

export function harnessLabel(harness: AgentHarness): string {
  return HARNESSES.find((h) => h.id === harness)!.label;
}

export function cliName(harness: CliHarness): string {
  return CLI_INFO[harness].name;
}

/** Every CLI harness's install status (null until checked) and whether a
 *  check is running. */
function useCliStatuses() {
  const status: Record<CliHarness, ClaudeCliStatus | null> = {
    claude: useClaudeCli((s) => s.status),
    codex: useCodexCli((s) => s.status),
    antigravity: useAntigravityCli((s) => s.status),
  };
  const checking: Record<CliHarness, boolean> = {
    claude: useClaudeCli((s) => s.checking),
    codex: useCodexCli((s) => s.checking),
    antigravity: useAntigravityCli((s) => s.checking),
  };
  return { status, checking };
}

/** Whether the thread's CLI harness can't run (its install is missing or
 *  broken). Checks the install whenever such a thread is open, or the
 *  harness menu is, so a missing CLI shows up before the user types. */
export function useCliBlocked(harness: AgentHarness, menuOpen: boolean): boolean {
  useEffect(() => {
    if (harness === "claude" || menuOpen) void useClaudeCli.getState().refresh();
    if (harness === "codex" || menuOpen) void useCodexCli.getState().refresh();
    if (harness === "antigravity" || menuOpen) void useAntigravityCli.getState().refresh();
  }, [harness, menuOpen]);
  const { status } = useCliStatuses();
  const cli = harness === "pi" ? null : status[harness];
  return cli !== null && cli.state !== "ok";
}

/** The thread's token use and spend for the stats, and whether to show the
 *  spend. Claude threads count only turns billed to an API key (on a Claude
 *  plan there's no spend; see claudeBilledCost); Codex and Antigravity report
 *  no prices, since the plan covers usage. */
export function harnessUsage(
  harness: AgentHarness,
  messages: unknown[],
  carried: SessionUsage | undefined,
): { usage: SessionUsage; showCost: boolean } {
  const piUsage = sessionUsage(messages, carried);
  const usage = harness === "claude" ? { ...piUsage, cost: claudeBilledCost(messages) } : piUsage;
  return { usage, showCost: harness === "pi" || (harness === "claude" && usage.cost > 0) };
}

/** A card above the composer when the thread's CLI is missing, broken or
 *  outdated. */
export function CliBanner({ harness }: { harness: AgentHarness }) {
  const { status, checking: checkingBy } = useCliStatuses();
  if (harness === "pi") return null;
  const info = CLI_INFO[harness];
  const cli = status[harness];
  const checking = checkingBy[harness];
  if (!cli) return null;
  if (cli.state === "ok") {
    if (!cli.outdated) return null;
    return (
      <div className="cli-banner note" role="status">
        <div className="cli-banner-detail">
          {info.versionCheck === "exact" ? (
            <>
              {info.name} {cli.version} isn't the version OpenNetOps is tested with. OpenNetOps
              turns its built-in tools off with a hook that was checked on that version only; if
              anything looks off, use the tested version.
            </>
          ) : (
            <>
              {info.name} {cli.version} is older than the version OpenNetOps is tested with. If
              something fails, update it with <code>{info.update}</code>.
            </>
          )}
        </div>
      </div>
    );
  }
  const store = info.store.getState();
  return (
    <div className="cli-banner" role="alert">
      <div className="cli-banner-title">
        {cli.state === "missing" ? (
          `${info.name} isn't installed, or OpenNetOps couldn't find it.`
        ) : (
          <>
            {info.name} at <code title={cli.path}>{cli.path}</code> didn't run.
          </>
        )}
      </div>
      <div className="cli-banner-detail">
        {cli.state === "missing" ? (
          <>
            {info.threads} use your own install and sign-in. Install {info.name} (
            <a href={info.setupUrl} target="_blank" rel="noreferrer">
              setup guide
            </a>
            ), run <code>{info.signIn}</code> once to sign in, then Recheck. Or start a thread on
            another harness instead.
            {info.vendorNote && <div className="cli-banner-vendor">{info.vendorNote}</div>}
          </>
        ) : (
          cli.error
        )}
      </div>
      <div className="cli-banner-actions">
        <button className="cli-banner-btn" onClick={() => void store.refresh()} disabled={checking}>
          {checking ? "Checking…" : "Recheck"}
        </button>
        <button className="cli-banner-btn" onClick={() => void store.locate()} disabled={checking}>
          Locate…
        </button>
        {cli.state === "invalid" && cli.source === "configured" && (
          <button className="cli-banner-btn" onClick={() => void store.useAutoDetect()} disabled={checking}>
            Auto-detect
          </button>
        )}
      </div>
    </div>
  );
}

/** The composer chip naming the thread's harness; it opens the harness menu
 *  until the thread is `locked` (its transcript belongs to that harness). */
export function HarnessChip(props: {
  harness: AgentHarness;
  locked: boolean;
  open: boolean;
  onToggle(): void;
}) {
  const label = harnessLabel(props.harness);
  return (
    <button
      className={`composer-chip harness${props.open ? " open" : ""}`}
      aria-label={`Harness: ${label}`}
      onClick={props.onToggle}
      disabled={props.locked}
      title={
        props.locked
          ? `This thread runs on ${label}. Start a new thread to use another harness.`
          : "Agent harness for this thread"
      }
    >
      <HarnessMark harness={props.harness} labelled={false} />
      {!props.locked && <IconChevronDown size={11} />}
    </button>
  );
}

/** The harness menu: picks the active thread's harness. */
export function HarnessMenu({ harness, onClose }: { harness: AgentHarness; onClose(): void }) {
  const activeSessionId = useChatSessions((s) => s.activeSessionId);
  const { status } = useCliStatuses();
  const hint = (h: (typeof HARNESSES)[number]) => {
    const st = h.id === "pi" ? null : status[h.id];
    return st && st.state !== "ok" ? "not found" : st?.state === "ok" ? `v${st.version}` : h.hint;
  };
  return (
    <div className="composer-popover reasoning" role="menu">
      {HARNESSES.map((h) => (
        <button
          key={h.id}
          className={`chip-menu-item${h.id === harness ? " selected" : ""}`}
          onClick={() => {
            if (activeSessionId) useChatSessions.getState().setHarness(activeSessionId, h.id);
            onClose();
          }}
          role="menuitemradio"
          aria-checked={h.id === harness}
        >
          <span className="harness-menu-name">
            <HarnessMark harness={h.id} labelled={false} />
            {h.label}
          </span>
          <span className="chip-menu-hint">{hint(h)}</span>
        </button>
      ))}
      <div className="chip-menu-note">Fixed once the thread has messages.</div>
    </div>
  );
}

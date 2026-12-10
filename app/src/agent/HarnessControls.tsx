// The chat panel's harness UI: the banner shown when a CLI harness's install
// is missing or outdated, and the per-harness usage shown in the stats.

import { useEffect } from "react";
import { openSettings } from "../lib/settingsDialog";
import { CLI_HARNESSES, type AgentHarness, type CliHarness } from "../types/harness";
import { useCliStatus } from "./cliStatusStore";
import { HARNESSES } from "./harnessRegistry";
import { sessionUsage, type SessionUsage } from "./sessionUsage";

export function cliName(harness: CliHarness): string {
  return HARNESSES[harness].cli.name;
}

/** Whether the thread's CLI harness can't run (its install is missing or
 *  broken). Checks the install whenever such a thread is open, or the
 *  harness menu is, so a missing CLI shows up before the user types. */
export function useCliBlocked(harness: AgentHarness, menuOpen: boolean): boolean {
  useEffect(() => {
    for (const h of CLI_HARNESSES) if (harness === h || menuOpen) void useCliStatus.getState().refresh(h);
  }, [harness, menuOpen]);
  const status = useCliStatus((s) => s.status);
  const cli = harness === "pi" ? null : status[harness];
  return cli !== null && cli.state !== "ok";
}

/** The thread's token use and spend for the stats, and whether to show the
 *  spend. A harness that can bill per turn counts only billed turns (Claude
 *  Code on a Claude plan has no spend; see claudeBilledCost); the others
 *  report no prices, since the plan covers usage. */
export function harnessUsage(
  harness: AgentHarness,
  messages: unknown[],
  carried: SessionUsage | undefined,
): { usage: SessionUsage; showCost: boolean } {
  const piUsage = sessionUsage(messages, carried);
  if (harness === "pi") return { usage: piUsage, showCost: true };
  const billed = HARNESSES[harness].billedCost;
  const usage = billed ? { ...piUsage, cost: billed(messages) } : piUsage;
  return { usage, showCost: !!billed && usage.cost > 0 };
}

/** A card above the composer when the thread's CLI is missing, broken or
 *  outdated. */
export function CliBanner({ harness }: { harness: AgentHarness }) {
  const cli = useCliStatus((s) => (harness === "pi" ? null : s.status[harness]));
  const checking = useCliStatus((s) => harness !== "pi" && s.checking[harness]);
  if (harness === "pi") return null;
  const info = HARNESSES[harness].cli;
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
        <div className="cli-banner-actions">
          <button className="cli-banner-btn" onClick={() => openSettings({ section: "agents", harness })}>
            Open in Settings
          </button>
        </div>
      </div>
    );
  }
  const store = useCliStatus.getState();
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
        <button className="cli-banner-btn" onClick={() => void store.refresh(harness)} disabled={checking}>
          {checking ? "Checking…" : "Recheck"}
        </button>
        <button className="cli-banner-btn" onClick={() => void store.locate(harness)} disabled={checking}>
          Locate…
        </button>
        {cli.state === "invalid" && cli.source === "configured" && (
          <button className="cli-banner-btn" onClick={() => void store.useAutoDetect(harness)} disabled={checking}>
            Auto-detect
          </button>
        )}
        <button className="cli-banner-btn" onClick={() => openSettings({ section: "agents", harness })}>
          Open in Settings
        </button>
      </div>
    </div>
  );
}

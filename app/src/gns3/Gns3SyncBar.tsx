/**
 * Canvas overlay for a GNS3-linked topology: which project it is, whether
 * changes are being pushed, Start all / Stop all and Refresh buttons, and any
 * problems the sync or a power action hit (each dismissable).
 */

import { useState } from "react";
import { useTopology } from "../editor/topologyStore";
import type { Gns3NodeAction } from "../lib/sidecar";
import { gns3PowerTargets, runGns3Power, useGns3 } from "./gns3Store";
import { refreshFromGns3, useGns3SyncUi } from "./gns3Sync";

export function Gns3SyncBar() {
  const link = useTopology((s) => s.gns3Link);
  const live = useGns3((s) => s.live);
  const busy = useGns3SyncUi((s) => s.busy);
  const issues = useGns3SyncUi((s) => s.issues);
  const dismiss = useGns3SyncUi((s) => s.dismiss);
  const status = useGns3((s) => s.status);
  const nodeBusy = useGns3((s) => Object.keys(s.busy).length > 0);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [powering, setPowering] = useState<Gns3NodeAction | null>(null);
  if (!link) return null;
  const targets = gns3PowerTargets(live ? Object.keys(status) : [], status);

  async function power(action: "start" | "stop") {
    try {
      const ids = action === "start" ? targets.start : targets.running;
      await runGns3Power(action, ids, "all", () => setPowering(action));
    } finally {
      setPowering(null);
    }
  }

  async function refresh() {
    setRefreshError(null);
    try {
      await refreshFromGns3();
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="gns3-sync-bar">
      <div className="gns3-sync-chip">
        <span className={`gns3-status-dot ${live ? "started" : "unknown"}`} />
        <span className="gns3-sync-project" title={link.server_url}>
          GNS3 · {link.project_name ?? "project"}
        </span>
        <span className="gns3-sync-state">
          {!live ? "not connected — edits wait" : busy ? "syncing…" : "in sync"}
        </span>
        {(targets.start.length > 0 || powering === "start") && (
          <button
            className="gns3-sync-button"
            disabled={nodeBusy || powering !== null}
            onClick={() => void power("start")}
            title="Start every stopped or paused node in the GNS3 project"
          >
            {powering === "start" ? "Starting…" : "Start all"}
          </button>
        )}
        {(targets.running.length > 0 || powering === "stop") && (
          <button
            className="gns3-sync-button"
            disabled={nodeBusy || powering !== null}
            onClick={() => void power("stop")}
            title="Stop every running node in the GNS3 project"
          >
            {powering === "stop" ? "Stopping…" : "Stop all"}
          </button>
        )}
        <button
          className="gns3-sync-button"
          disabled={!live || busy}
          onClick={() => void refresh()}
          title="Re-read the project from GNS3 (picks up changes made in the GNS3 GUI)"
        >
          Refresh
        </button>
      </div>
      {refreshError && (
        <div className="gns3-sync-issue">
          <span>{refreshError}</span>
          <button aria-label="Dismiss" onClick={() => setRefreshError(null)}>
            ×
          </button>
        </div>
      )}
      {issues.map((i) => (
        <div key={i.id} className="gns3-sync-issue">
          <span>{i.message}</span>
          <button aria-label="Dismiss" onClick={() => dismiss(i.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

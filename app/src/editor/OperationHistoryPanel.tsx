import { useMemo, useState } from "react";
import { useTopology } from "./topologyStore";
import {
  useOperationHistory,
  recordsForPath,
  recordMode,
  type OperationRecord,
} from "../agent/operationHistoryStore";
import type { Mode } from "../lib/sidecar";

const STATUS_LABEL: Record<OperationRecord["status"], string> = {
  ok: "OK",
  partial: "Partial",
  failed: "Failed",
  rejected: "Rejected",
};

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Central, durable audit log of every device-command execution (agent +
 *  canvas quick actions) for the currently open topology. Mirrors the
 *  ValidationPanel toolbar-button + side-panel pattern. */
export function OperationHistoryPanel() {
  const topologyPath = useTopology((s) => s.filePath);
  const allRecords = useOperationHistory((s) => s.records);
  const removeRecord = useOperationHistory((s) => s.remove);
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deviceFilter, setDeviceFilter] = useState<string>("");
  const [modeFilter, setModeFilter] = useState<"all" | Mode>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | OperationRecord["status"]>(
    "all",
  );

  const records = useMemo(
    () => recordsForPath(allRecords, topologyPath),
    [allRecords, topologyPath],
  );

  const deviceOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) for (const d of r.devices) set.add(d);
    return [...set].sort();
  }, [records]);

  const filtered = useMemo(
    () =>
      records.filter((r) => {
        if (deviceFilter && !r.devices.includes(deviceFilter)) return false;
        if (modeFilter !== "all" && recordMode(r) !== modeFilter) return false;
        if (statusFilter !== "all" && r.status !== statusFilter) return false;
        return true;
      }),
    [records, deviceFilter, modeFilter, statusFilter],
  );

  return (
    <>
      <button
        className="validation-button"
        onClick={() => setOpen((v) => !v)}
        title="Operation history"
      >
        Operations{records.length > 0 ? ` (${records.length})` : ""}
      </button>
      {open && (
        <div className="validation-panel ophistory-panel">
          <div className="validation-header">
            <strong>Operation history</strong>
            <button className="link-button" onClick={() => setOpen(false)}>
              close
            </button>
          </div>

          {records.length === 0 ? (
            <div className="hint">
              No operations recorded yet for this topology. Commands run by the
              agent or via canvas quick actions will appear here.
            </div>
          ) : (
            <>
              <div className="ophistory-filters">
                <select
                  value={deviceFilter}
                  onChange={(e) => setDeviceFilter(e.target.value)}
                >
                  <option value="">All devices</option>
                  {deviceOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <select
                  value={modeFilter}
                  onChange={(e) => setModeFilter(e.target.value as "all" | Mode)}
                >
                  <option value="all">All modes</option>
                  <option value="show">show</option>
                  <option value="config">config</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as "all" | OperationRecord["status"])
                  }
                >
                  <option value="all">All statuses</option>
                  <option value="ok">OK</option>
                  <option value="partial">Partial</option>
                  <option value="failed">Failed</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>

              {filtered.length === 0 ? (
                <div className="hint">No operations match the current filters.</div>
              ) : (
                <ul className="ophistory-list">
                  {filtered.map((r) => {
                    const expanded = expandedId === r.id;
                    return (
                      <li key={r.id} className="ophistory-item">
                        <div
                          className="ophistory-row"
                          onClick={() => setExpandedId(expanded ? null : r.id)}
                        >
                          <span className={`ophistory-status ${r.status}`}>
                            {STATUS_LABEL[r.status]}
                          </span>
                          <span className="ophistory-main">
                            <span className="ophistory-request">{r.request}</span>
                            <span className="ophistory-meta">
                              {formatTime(r.startedAt)} · {r.devices.join(", ") || "—"}{" "}
                              · {recordMode(r)} · {formatDuration(r.durationMs)} ·{" "}
                              {r.source === "quick_action" ? "quick action" : "agent"}
                              {r.approval === "approved" ? " · approved" : ""}
                            </span>
                          </span>
                        </div>
                        {expanded && (
                          <div className="ophistory-detail">
                            {r.error && (
                              <div className="ophistory-error">error: {r.error}</div>
                            )}
                            {r.batches === null ? (
                              <div className="hint">
                                {r.approval === "rejected"
                                  ? "Config batch rejected — nothing was executed."
                                  : "No output (the command failed before producing results)."}
                              </div>
                            ) : (
                              r.batches.map((b, bi) => (
                                <div key={`${b.device}-${bi}`} className="ophistory-batch">
                                  <div className="ophistory-batch-title">
                                    {b.device} [{b.mode}] {b.ok ? "OK" : "FAIL"}
                                    {b.error ? ` — ${b.error}` : ""}
                                  </div>
                                  {b.results.map((c, ci) => (
                                    <div key={ci} className="ophistory-cmd">
                                      <div className="ophistory-cmd-line">
                                        $ {c.command}{" "}
                                        <span className="ophistory-cmd-dur">
                                          ({c.duration_ms} ms
                                          {c.truncated ? ", truncated" : ""})
                                        </span>
                                      </div>
                                      {c.output && (
                                        <pre className="ophistory-output">{c.output}</pre>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ))
                            )}
                            <button
                              className="link-button ophistory-delete"
                              onClick={(e) => {
                                e.stopPropagation();
                                void removeRecord(r.id);
                                if (expandedId === r.id) setExpandedId(null);
                              }}
                            >
                              delete entry
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

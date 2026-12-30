import { useMemo, useState, type ReactNode } from "react";
import { useTopology } from "./topologyStore";
import {
  useOperationHistory,
  recordsForTopology,
  recordMode,
  type OperationRecord,
} from "../agent/operationHistoryStore";
import type { Mode } from "../lib/sidecar";
import { Select } from "../ui/Select";

const SOURCE_LABEL: Record<OperationRecord["source"], string> = {
  agent: "agent",
  quick_action: "quick action",
  state_check: "state check",
  terminal: "terminal",
};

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
 *  canvas quick actions) for the currently open topology, shown as a
 *  side-panel view. */
export function OperationHistoryPanel({ header }: { header: ReactNode }) {
  const topologyPath = useTopology((s) => s.filePath);
  const loadSeq = useTopology((s) => s.loadSeq);
  const allRecords = useOperationHistory((s) => s.records);
  const removeRecord = useOperationHistory((s) => s.remove);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deviceFilter, setDeviceFilter] = useState<string>("");
  const [modeFilter, setModeFilter] = useState<"all" | Mode>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | OperationRecord["status"]>(
    "all",
  );

  const records = useMemo(
    () => recordsForTopology(allRecords, topologyPath, loadSeq),
    [allRecords, topologyPath, loadSeq],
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
    <div className="side-panel">
      {header}
      <div className="side-panel-body ophistory-body">
        {records.length === 0 ? (
          <div className="hint">
            No operations recorded yet for this topology. Commands run by the
            agent or via canvas quick actions will appear here.
          </div>
        ) : (
          <>
            <div className="ophistory-filters">
              <Select
                compact
                value={deviceFilter}
                onChange={setDeviceFilter}
                ariaLabel="Filter by device"
                items={[
                  { value: "", label: "All devices" },
                  ...deviceOptions.map((d) => ({ value: d, label: d })),
                ]}
              />
              <Select<"all" | Mode>
                compact
                value={modeFilter}
                onChange={setModeFilter}
                ariaLabel="Filter by mode"
                items={[
                  { value: "all", label: "All modes" },
                  { value: "show", label: "show" },
                  { value: "config", label: "config" },
                ]}
              />
              <Select<"all" | OperationRecord["status"]>
                compact
                value={statusFilter}
                onChange={setStatusFilter}
                ariaLabel="Filter by status"
                items={[
                  { value: "all", label: "All statuses" },
                  { value: "ok", label: "OK" },
                  { value: "partial", label: "Partial" },
                  { value: "failed", label: "Failed" },
                  { value: "rejected", label: "Rejected" },
                ]}
              />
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
                            {SOURCE_LABEL[r.source]}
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
    </div>
  );
}

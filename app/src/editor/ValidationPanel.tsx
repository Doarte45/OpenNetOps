import { useMemo, useState } from "react";
import { useTopology } from "./topologyStore";
import type { TopologyWarning, WarningSeverity } from "../lib/sidecar";

const SEVERITY_ORDER: WarningSeverity[] = ["error", "warning", "info"];

const SEVERITY_LABEL: Record<WarningSeverity, string> = {
  error: "Errors",
  warning: "Warnings",
  info: "Info",
};

/** Central list of topology issues returned by the sidecar's /topology
 *  validation. Clicking a row selects the offending node on the canvas. */
export function ValidationPanel() {
  const warnings = useTopology((s) => s.backendWarnings);
  const setSelection = useTopology((s) => s.setSelection);
  const nodes = useTopology((s) => s.nodes);
  const [open, setOpen] = useState(false);

  const counts = useMemo(() => {
    const c: Record<WarningSeverity, number> = { error: 0, warning: 0, info: 0 };
    for (const w of warnings) c[w.severity] += 1;
    return c;
  }, [warnings]);

  const total = counts.error + counts.warning;

  const grouped = useMemo(() => {
    const out: Record<WarningSeverity, TopologyWarning[]> = {
      error: [],
      warning: [],
      info: [],
    };
    for (const w of warnings) out[w.severity].push(w);
    return out;
  }, [warnings]);

  const focusNode = (w: TopologyWarning) => {
    const target =
      nodes.find((n) => n.id === w.node_id) ??
      nodes.find((n) => n.name === w.node_name);
    if (!target) return;
    setSelection([{ kind: "node", id: target.id }]);
  };

  return (
    <>
      <button
        className={`validation-button ${total > 0 ? "has-issues" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="Topology validation issues"
      >
        Issues{total > 0 ? ` (${total})` : ""}
      </button>
      {open && (
        <div className="validation-panel">
          <div className="validation-header">
            <strong>Topology issues</strong>
            <button className="link-button" onClick={() => setOpen(false)}>
              close
            </button>
          </div>
          {warnings.length === 0 ? (
            <div className="hint">
              No issues. Every device on the canvas is either ready or
              intentionally unconfigured.
            </div>
          ) : (
            SEVERITY_ORDER.map((sev) =>
              grouped[sev].length === 0 ? null : (
                <div key={sev} className={`validation-group ${sev}`}>
                  <div className="validation-group-title">
                    {SEVERITY_LABEL[sev]} ({grouped[sev].length})
                  </div>
                  <ul>
                    {grouped[sev].map((w, i) => (
                      <li
                        key={`${w.code}-${w.node_id ?? w.node_name ?? "_"}-${i}`}
                        onClick={() => focusNode(w)}
                        className={w.node_id || w.node_name ? "clickable" : ""}
                      >
                        {w.node_name && (
                          <span className="validation-node">{w.node_name}</span>
                        )}
                        <span className="validation-message">{w.message}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ),
            )
          )}
        </div>
      )}
    </>
  );
}

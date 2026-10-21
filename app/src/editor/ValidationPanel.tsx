import { useMemo, type ReactNode } from "react";
import { useTopology } from "./topologyStore";
import type { TopologyWarning, WarningSeverity } from "../lib/sidecar";

const SEVERITY_ORDER: WarningSeverity[] = ["error", "warning", "info"];

const SEVERITY_LABEL: Record<WarningSeverity, string> = {
  error: "Errors",
  warning: "Warnings",
  info: "Info",
};

/** Errors + warnings (info excluded) for the activity-bar badge, and
 *  whether any are errors (which turns the badge red). */
export function useIssueCount(): { count: number; hasErrors: boolean } {
  const warnings = useTopology((s) => s.backendWarnings);
  return useMemo(() => {
    let count = 0;
    let hasErrors = false;
    for (const w of warnings) {
      if (w.severity === "error") hasErrors = true;
      if (w.severity !== "info") count += 1;
    }
    return { count, hasErrors };
  }, [warnings]);
}

/** Central list of topology issues returned by the sidecar's /topology
 *  validation, shown as a side-panel view. Clicking a row selects the
 *  offending node on the canvas. */
export function ValidationPanel({ header }: { header: ReactNode }) {
  const warnings = useTopology((s) => s.backendWarnings);
  const setSelection = useTopology((s) => s.setSelection);
  const nodes = useTopology((s) => s.nodes);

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
    <div className="side-panel">
      {header}
      <div className="side-panel-body validation-body">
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
    </div>
  );
}

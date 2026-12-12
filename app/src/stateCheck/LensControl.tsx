import { useStateCheck, type Lens } from "./stateCheckStore";
import { areaColor } from "./lensColors";
import { areaLabel } from "./areas";

const LENSES: { id: Lens; label: string }[] = [
  { id: "physical", label: "Physical" },
  { id: "health", label: "Health" },
  { id: "ospf", label: "OSPF areas" },
];

function time(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Bottom-right canvas overlay: switch between lenses once a state check has
 *  run, with a legend for the active one. */
export function LensControl() {
  const snapshot = useStateCheck((s) => s.snapshot);
  const lens = useStateCheck((s) => s.lens);
  const setLens = useStateCheck((s) => s.setLens);
  const running = useStateCheck((s) => s.running);
  const requestPanel = useStateCheck((s) => s.requestPanel);
  if (!snapshot) return null;
  const ospf = snapshot.ospf;

  return (
    <div className="lens-dock">
      {lens === "health" && (
        <div className="lens-legend">
          <div className="lens-legend-row"><i className="lens-swatch" style={{ background: "var(--ok)" }} />Healthy</div>
          <div className="lens-legend-row"><i className="lens-swatch dashed" style={{ color: "var(--warn)" }} />Degraded</div>
          <div className="lens-legend-row"><i className="lens-swatch dashed" style={{ color: "var(--err)" }} />Broken</div>
          <div className="lens-legend-row"><i className="lens-swatch" style={{ background: "var(--edge)", opacity: 0.5 }} />Not checked</div>
        </div>
      )}
      {lens === "ospf" && ospf && (
        <div className="lens-legend">
          <div className="lens-legend-title">OSPF areas</div>
          {ospf.areas.map((a) => (
            <div key={a} className="lens-legend-row" title={ospf.areaRouters[a]?.join(", ")}>
              <i className="lens-swatch band" style={{ background: areaColor(a, ospf.areas) }} />
              <span>
                Area {areaLabel(a)}
                {a === "0.0.0.0" ? " (backbone)" : ospf.areaTypes[a] && ospf.areaTypes[a] !== "normal" ? ` (${ospf.areaTypes[a] === "nssa" ? "NSSA" : "stub"})` : ""}
              </span>
              <span className="lens-legend-dim">{ospf.areaRouters[a]?.join(" ")}</span>
            </div>
          ))}
          <div className="lens-legend-row"><i className="lens-swatch dashed" style={{ color: "var(--err)" }} />Area mismatch / no adjacency</div>
        </div>
      )}
      <div className="lens-switch" role="tablist" aria-label="Canvas lens">
        {LENSES.map((l) => {
          const disabled = l.id === "ospf" && !ospf;
          return (
            <button
              key={l.id}
              role="tab"
              aria-selected={lens === l.id}
              className={lens === l.id ? "on" : ""}
              disabled={disabled}
              title={disabled ? "No checked device runs OSPF" : undefined}
              onClick={() => setLens(l.id)}
            >
              {l.label}
            </button>
          );
        })}
        <button className="lens-stamp" onClick={requestPanel} title="Show the state check results">
          {running ? "Checking…" : `Checked ${time(snapshot.at)}`}
        </button>
      </div>
    </div>
  );
}

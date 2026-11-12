import type { StateCheckDetails } from "../agent/tools";
import { useCanvasHighlight } from "../editor/canvasHighlight";
import { useStateCheck } from "./stateCheckStore";

export function isStateCheckDetails(d: unknown): d is StateCheckDetails {
  return !!d && typeof d === "object" && (d as { stateCheck?: unknown }).stateCheck === true;
}

/** Body of a check_state card in the chat: the findings, each of which can
 *  be shown on the canvas, and a way into the State panel. */
export function StateCheckCard({ details }: { details: StateCheckDetails }) {
  const current = useStateCheck((s) => s.snapshot?.at === details.at);
  const serious = details.findings.filter((f) => f.severity !== "info");
  const notes = details.findings.length - serious.length;

  function show(findingId: string | null, nodeIds: string[]) {
    const st = useStateCheck.getState();
    if (st.lens === "physical") st.setLens("health");
    st.selectFinding(findingId);
    st.requestPanel();
    if (nodeIds.length) useCanvasHighlight.getState().pulseNodes(nodeIds);
  }

  return (
    <div className="state-card">
      <div className="state-card-meta">
        {details.devices} device{details.devices === 1 ? "" : "s"} ·{" "}
        {serious.length === 0 ? "no problems found" : `${serious.length} problem${serious.length === 1 ? "" : "s"}`}
        {notes > 0 && ` · ${notes} note${notes === 1 ? "" : "s"}`}
        {details.reused && " · reused the latest check"}
      </div>
      {serious.map((f) => (
        <div key={f.id} className="state-card-finding">
          <span className={`state-dot ${f.severity}`} />
          <span className="state-card-title">{f.title}</span>
          {current && (
            <button className="link-button" onClick={() => show(f.id, f.nodeIds)}>
              Show on canvas
            </button>
          )}
        </div>
      ))}
      {current ? (
        <button className="link-button state-card-open" onClick={() => show(null, [])}>
          Open the full results
        </button>
      ) : (
        <div className="state-card-meta">A newer check has replaced this one.</div>
      )}
    </div>
  );
}

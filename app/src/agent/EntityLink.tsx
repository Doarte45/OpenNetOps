import { useMemo, type ReactNode } from "react";
import { focusNodes } from "../editor/canvasBridge";
import { useTopology } from "../editor/topologyStore";
import { describeEntity, resolveEntity, type EntityRef } from "./entityRefs";

/** A chip for a device, link, interface or IP mentioned in the chat. Clicking
 *  selects it — which opens it in the Inspector — and brings it into view.
 *  Resolved live, so a renamed or deleted target shows as faded. */
export function EntityLink({ entity, children }: { entity: EntityRef; children?: ReactNode }) {
  const nodes = useTopology((s) => s.nodes);
  const links = useTopology((s) => s.links);
  const setSelection = useTopology((s) => s.setSelection);
  const target = useMemo(() => resolveEntity(entity, nodes, links), [entity, nodes, links]);
  const label = describeEntity(entity);

  return (
    <button
      type="button"
      className={`entity-ref ${entity.kind}${target ? "" : " missing"}`}
      title={target ? `Open ${label}` : `${label} isn't on the canvas`}
      disabled={!target}
      onClick={() => {
        if (!target) return;
        setSelection(target.selection);
        focusNodes(target.focus);
      }}
    >
      {children ?? label}
    </button>
  );
}

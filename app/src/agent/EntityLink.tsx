import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import { focusNodes } from "../editor/canvasBridge";
import { useTopology } from "../editor/topologyStore";
import { useCanvasHighlight } from "../editor/canvasHighlight";
import { describeEntity, resolveEntity, type EntityRef } from "./entityRefs";

/** A chip for a device, link, interface or IP mentioned in the chat. Hovering
 *  highlights it on the canvas; clicking selects it — which opens it in the
 *  Inspector — pans to it only if it's off-screen, and pulses it. Subscribes
 *  to `structureVersion` (not `nodes`/`links`) so 60fps canvas drags never
 *  re-render transcript chips. */
export const EntityLink = memo(function EntityLink({
  entity,
  children,
}: {
  entity: EntityRef;
  children?: ReactNode;
}) {
  const structureVersion = useTopology((s) => s.structureVersion);
  const setSelection = useTopology((s) => s.setSelection);
  const setHovered = useCanvasHighlight((s) => s.setHovered);
  const pulseNodes = useCanvasHighlight((s) => s.pulseNodes);
  const hovering = useRef(false);
  // A chip can unmount under the pointer (thread switch) — don't leave its
  // highlight stuck on the canvas.
  useEffect(() => () => {
    if (hovering.current) setHovered([]);
  }, [setHovered]);
  const target = useMemo(() => {
    void structureVersion;
    const { nodes, links } = useTopology.getState();
    return resolveEntity(entity, nodes, links);
  }, [entity, structureVersion]);
  const label = describeEntity(entity);

  return (
    <button
      type="button"
      className={`entity-ref ${entity.kind}${target ? "" : " missing"}`}
      title={target ? `Open ${label}` : `${label} isn't on the canvas`}
      disabled={!target}
      onMouseEnter={() => {
        if (!target) return;
        hovering.current = true;
        setHovered(target.focus);
      }}
      onMouseLeave={() => {
        if (!hovering.current) return;
        hovering.current = false;
        setHovered([]);
      }}
      onClick={() => {
        if (!target) return;
        setSelection(target.selection);
        pulseNodes(target.focus, focusNodes(target.focus));
      }}
    >
      {children ?? label}
    </button>
  );
});

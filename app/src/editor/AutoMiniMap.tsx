import { memo } from "react";
import { MiniMap, getNodesBounds, useNodesStore, useShallow, useViewportStore, type Node } from "@xyflow/react";

const MINIMAP_STYLE = { width: 150, height: 96 };
const minimapNodeColor = (n: Node) => (n.selected ? "var(--accent)" : "var(--minimap-node)");

/** Isolated minimap wrapper so CanvasInner never subscribes to React Flow's
 *  nodeLookup or viewport transform when the topology is small or fits. */
export const AutoMiniMap = memo(function AutoMiniMap({ onInteract }: { onInteract(): void }) {
  const bounds = useNodesStore(
    useShallow((s) => {
      const all = Array.from(s.nodeLookup.values());
      if (all.length === 0) return null;
      const { x, y, width, height } = getNodesBounds(all, { nodeLookup: s.nodeLookup });
      return { x, y, width, height };
    }),
  );
  const contentFits = useViewportStore((s) => {
    const r = bounds;
    if (!r || !s.width || !s.height) return true;
    const [tx, ty, z] = s.transform;
    return (
      r.x * z + tx >= -4 &&
      r.y * z + ty >= -4 &&
      (r.x + r.width) * z + tx <= s.width + 4 &&
      (r.y + r.height) * z + ty <= s.height + 4
    );
  });
  if (contentFits) return null;
  return (
    <MiniMap
      position="bottom-left"
      pannable
      zoomable
      onPointerDownCapture={onInteract}
      onWheelCapture={onInteract}
      nodeColor={minimapNodeColor}
      nodeBorderRadius={3}
      nodeStrokeWidth={0}
      maskColor="var(--minimap-mask)"
      style={MINIMAP_STYLE}
    />
  );
});

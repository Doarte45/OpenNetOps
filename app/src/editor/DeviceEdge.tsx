import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from "reactflow";

export interface DeviceEdgeData {
  sourceInterface?: string;
  targetInterface?: string;
  showLabels?: boolean;
  /** 0-based index of this link among siblings sharing the same source handle. */
  sourceSiblingIndex?: number;
  /** Total links sharing the same source handle. */
  sourceSiblingCount?: number;
  targetSiblingIndex?: number;
  targetSiblingCount?: number;
  /** Total links where this is the source node, across ALL handles. */
  sourceNodeLinkCount?: number;
  /** Total links where this is the target node, across ALL handles. */
  targetNodeLinkCount?: number;
  /** Handle id strings ("t"/"b"/"l"/"r") so the edge can spread sibling
   *  labels along the handle's perpendicular axis. */
  sourceHandleId?: string;
  targetHandleId?: string;
}

/** Unit vector along the axis perpendicular to a handle.
 *  Top/Bottom handles use the horizontal axis; Left/Right use vertical. */
function handlePerpendicular(handleId: string | undefined): { x: number; y: number } {
  if (handleId === "l" || handleId === "r") return { x: 0, y: 1 };
  return { x: 1, y: 0 };
}

/**
 * Custom edge that anchors interface labels near each endpoint rather than at
 * the midpoint, so closely-packed nodes don't cause the label to overlap the
 * other device. Falls back to no label if the field is empty.
 *
 * The offset is computed along the bezier-tangent direction at each endpoint
 * so the label sits "outside" the node along the edge's natural exit.
 */
function DeviceEdgeImpl(props: EdgeProps<DeviceEdgeData>) {
  const {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    style,
    markerEnd,
    selected,
    data,
  } = props;

  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  // Edge direction (used by anchor, label projection, and sibling offsets).
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len; // unit direction source -> target
  const uy = dy / len;

  // Hide labels when the endpoints are too close together for them both to
  // fit. The constraint depends on the edge's orientation: a horizontal edge
  // needs the labels' widths to fit; a vertical edge only needs their
  // heights. We project each label's bounding box onto the edge direction:
  //   projected = W*|ux| + H*|uy|
  // Labels still show when the edge is selected so the user can verify
  // wiring on dense topologies.
  const labelGap = 20;
  const charWidth = 6.2;
  const labelChromePx = 14; // padding (5*2) + border (1*2) + 2px slack
  const labelHeight = 16;
  const projectedSize = (text: string | undefined) => {
    if (!text) return 0;
    const w = text.length * charWidth + labelChromePx;
    return w * Math.abs(ux) + labelHeight * Math.abs(uy);
  };
  const requiredLength =
    projectedSize(data?.sourceInterface) +
    projectedSize(data?.targetInterface) +
    2 * labelGap +
    8;

  const endpointDistance = len;
  const tooClose = endpointDistance < requiredLength;

  // When a node has too many links on one side, the labels on that side
  // stack visually no matter how we space them. Two separate triggers:
  //   - too many links sharing a single handle (per-handle overflow)
  //   - too many links anywhere on the node (per-node overflow; catches the
  //     case where users connect from a mix of top/bottom/left/right handles)
  // The OTHER side's label still shows since each lands at a unique target.
  // Selection always overrides both.
  const MAX_PER_HANDLE = 4;
  const MAX_PER_NODE = 5;
  const srcOverpacked =
    (data?.sourceSiblingCount ?? 0) > MAX_PER_HANDLE ||
    (data?.sourceNodeLinkCount ?? 0) > MAX_PER_NODE;
  const tgtOverpacked =
    (data?.targetSiblingCount ?? 0) > MAX_PER_HANDLE ||
    (data?.targetNodeLinkCount ?? 0) > MAX_PER_NODE;

  const baseShow = data?.showLabels !== false && !tooClose;
  const showSrc = (baseShow && !srcOverpacked) || selected;
  const showTgt = (baseShow && !tgtOverpacked) || selected;

  const srcLabel = showSrc ? data?.sourceInterface : undefined;
  const tgtLabel = showTgt ? data?.targetInterface : undefined;

  // Sibling offset: when multiple links share the same handle on a node,
  // spread their labels along the HANDLE'S perpendicular axis (always
  // horizontal for top/bottom handles, vertical for left/right). Using the
  // handle-perpendicular instead of the edge-perpendicular keeps the
  // spacing consistent regardless of how the edges fan out, and means
  // sibling indices sorted by target position visually line up with the
  // labels' left-to-right (or top-to-bottom) order.
  const labelStepBase = labelHeight + 4;
  const srcPerp = handlePerpendicular(data?.sourceHandleId);
  const tgtPerp = handlePerpendicular(data?.targetHandleId);
  // For horizontal spreading, use a larger step that accommodates the label
  // width; for vertical spreading the label-height-based step is fine.
  const srcStep = srcPerp.x !== 0
    ? Math.max(labelStepBase, (data?.sourceInterface?.length ?? 0) * charWidth + labelChromePx + 4)
    : labelStepBase;
  const tgtStep = tgtPerp.x !== 0
    ? Math.max(labelStepBase, (data?.targetInterface?.length ?? 0) * charWidth + labelChromePx + 4)
    : labelStepBase;
  const srcSibOffset =
    ((data?.sourceSiblingIndex ?? 0) - ((data?.sourceSiblingCount ?? 1) - 1) / 2) *
    srcStep;
  const tgtSibOffset =
    ((data?.targetSiblingIndex ?? 0) - ((data?.targetSiblingCount ?? 1) - 1) / 2) *
    tgtStep;

  const srcLabelX = sourceX + ux * labelGap + srcPerp.x * srcSibOffset;
  const srcLabelY = sourceY + uy * labelGap + srcPerp.y * srcSibOffset;
  const tgtLabelX = targetX - ux * labelGap + tgtPerp.x * tgtSibOffset;
  const tgtLabelY = targetY - uy * labelGap + tgtPerp.y * tgtSibOffset;

  // Anchor labels so they grow AWAY from their device, not over it. For the
  // source label, that means anchoring on the side facing the source: when
  // the edge goes mostly to the right (ux ≈ 1) the label is left-anchored
  // (translateX 0%) so its text extends rightward; when ux ≈ -1 it's
  // right-anchored (translateX -100%). The target label uses the opposite
  // sign so it always grows toward the source.
  //   translateX% = -50% + ux*50% (source)  or  -50% - ux*50% (target)
  // Same shape for Y using uy.
  const srcAnchor = anchorFromDir(ux, uy);
  const tgtAnchor = anchorFromDir(-ux, -uy);

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      <EdgeLabelRenderer>
        {srcLabel && (
          <div
            className={`edge-iface ${selected ? "selected" : ""}`}
            style={{
              transform: `translate(${srcAnchor.tx}, ${srcAnchor.ty}) translate(${srcLabelX}px, ${srcLabelY}px)`,
            }}
          >
            {srcLabel}
          </div>
        )}
        {tgtLabel && (
          <div
            className={`edge-iface ${selected ? "selected" : ""}`}
            style={{
              transform: `translate(${tgtAnchor.tx}, ${tgtAnchor.ty}) translate(${tgtLabelX}px, ${tgtLabelY}px)`,
            }}
          >
            {tgtLabel}
          </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
}

/** Build a CSS transform anchor that places the label so it grows along
 *  (ux, uy). Smoothly interpolates between centered and edge-anchored. */
function anchorFromDir(ux: number, uy: number): { tx: string; ty: string } {
  const tx = `${-50 + ux * 50}%`;
  const ty = `${-50 + uy * 50}%`;
  return { tx, ty };
}

export const DeviceEdge = memo(DeviceEdgeImpl);

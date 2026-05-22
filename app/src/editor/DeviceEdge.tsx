import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getStraightPath,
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
  /** Retained for back-compat with stored topologies; unused for routing
   *  now that all edges anchor at device-center. */
  sourceHandleId?: string;
  targetHandleId?: string;
}

/**
 * Custom edge: straight line between device centers, with interface labels
 * anchored near each endpoint (not at the midpoint) so closely-packed nodes
 * don't cause labels to overlap the other device. Sibling labels sharing an
 * endpoint spread along the edge's perpendicular.
 */
function DeviceEdgeImpl(props: EdgeProps<DeviceEdgeData>) {
  const {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    style,
    markerEnd,
    selected,
    data,
  } = props;

  const [edgePath] = getStraightPath({ sourceX, sourceY, targetX, targetY });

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
  // Endpoints now sit at device CENTER (single hidden center handle), so the
  // label anchor has to first clear the icon's silhouette before applying
  // the visible gap. nodeRadius is the half-extent of the device symbol
  // along the edge direction; labelGap is the extra breathing room past it.
  const nodeRadius = 30; // device symbol is ~56px → ~28 radius + 2 slack
  const labelGap = 8;
  const endpointOffset = nodeRadius + labelGap;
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
    2 * endpointOffset +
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

  // Sibling offset: when multiple links share an endpoint, spread their
  // labels along the edge's perpendicular (-uy, ux). Step size combines
  // label height + a width-aware bump so steeper-horizontal edges (whose
  // labels span more horizontal pixels) don't overlap.
  const perpX = -uy;
  const perpY = ux;
  const labelStepBase = labelHeight + 4;
  const stepFor = (text: string | undefined) => {
    const widthStep = (text?.length ?? 0) * charWidth + labelChromePx + 4;
    // Blend by perpendicular orientation: horizontal perp → width-driven.
    return Math.max(labelStepBase, widthStep * Math.abs(perpX) + labelStepBase * Math.abs(perpY));
  };
  const srcStep = stepFor(data?.sourceInterface);
  const tgtStep = stepFor(data?.targetInterface);
  const srcSibOffset =
    ((data?.sourceSiblingIndex ?? 0) - ((data?.sourceSiblingCount ?? 1) - 1) / 2) *
    srcStep;
  const tgtSibOffset =
    ((data?.targetSiblingIndex ?? 0) - ((data?.targetSiblingCount ?? 1) - 1) / 2) *
    tgtStep;

  const srcLabelX = sourceX + ux * endpointOffset + perpX * srcSibOffset;
  const srcLabelY = sourceY + uy * endpointOffset + perpY * srcSibOffset;
  const tgtLabelX = targetX - ux * endpointOffset + perpX * tgtSibOffset;
  const tgtLabelY = targetY - uy * endpointOffset + perpY * tgtSibOffset;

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

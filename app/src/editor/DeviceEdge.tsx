import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getStraightPath,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { useEdgeSimPath } from "./simPathLens";
import { useEdgeLens } from "../stateCheck/canvasLens";

export type DeviceEdgeData = {
  sourceInterface?: string;
  targetInterface?: string;
  showLabels?: boolean;
  /** That end's node is selected: always show its port name there, even when
   *  the link is short or the canvas is zoomed out. */
  sourceSelected?: boolean;
  targetSelected?: boolean;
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
};

export type DeviceFlowEdge = Edge<DeviceEdgeData, "device">;

/**
 * Custom edge: straight line between device centers, with interface labels
 * anchored near each endpoint (not at the midpoint) so closely-packed nodes
 * don't cause labels to overlap the other device. Sibling labels sharing an
 * endpoint spread along the edge's perpendicular.
 */
function DeviceEdgeImpl(props: EdgeProps<DeviceFlowEdge>) {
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
  const lens = useEdgeLens(id);
  const simPath = useEdgeSimPath(id);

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
  const nodeRadius = 36; // ~28px symbol radius + room for the selection ring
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

  // On a short link, pull the labels in toward the icons (down to just
  // clearing them) before giving up on showing them.
  const MIN_OFFSET = endpointOffset;
  const slack = (len - (requiredLength - 2 * endpointOffset)) / 2;
  const fitOffset = Math.min(endpointOffset, slack);
  const tooClose = fitOffset < MIN_OFFSET;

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
  const showSrc = (baseShow && !srcOverpacked) || selected || !!data?.sourceSelected;
  const showTgt = (baseShow && !tgtOverpacked) || selected || !!data?.targetSelected;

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

  // The device name sits under the icon, so a link leaving downward needs its
  // port label pushed further out to clear it.
  const NAME_CLEARANCE = 16;
  const srcOffset = Math.max(MIN_OFFSET, fitOffset) + NAME_CLEARANCE * Math.max(0, uy);
  const tgtOffset = Math.max(MIN_OFFSET, fitOffset) + NAME_CLEARANCE * Math.max(0, -uy);
  // Labels sit on the line itself (their pill masks it), so it's always clear
  // which link and which end they belong to.
  const side = 0;
  const srcLabelX = sourceX + ux * srcOffset + perpX * (srcSibOffset + side);
  const srcLabelY = sourceY + uy * srcOffset + perpY * (srcSibOffset + side);
  const tgtLabelX = targetX - ux * tgtOffset + perpX * (tgtSibOffset + side);
  const tgtLabelY = targetY - uy * tgtOffset + perpY * (tgtSibOffset + side);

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

  // State-check lens: colour/dash the link, highlighter bands underneath
  // (OSPF areas; split at the midpoint when the two ends disagree), a glow
  // for the finding selected in the State panel, and a problem chip.
  const midX = (sourceX + targetX) / 2;
  const midY = (sourceY + targetY) / 2;
  const lensStyle = lens.stroke
    ? {
        ...style,
        stroke: lens.stroke,
        strokeWidth: lens.strokeWidth,
        strokeDasharray: lens.dash,
        opacity: lens.opacity,
      }
    : lens.opacity !== undefined
      ? { ...style, opacity: lens.opacity }
      : style;
  const baseStyle =
    // Links of the selected device take the accent, so its neighbourhood reads at a glance.
    data?.sourceSelected || data?.targetSelected
      ? { ...lensStyle, stroke: "var(--accent)", strokeWidth: 2 }
      : lensStyle;

  return (
    <>
      {lens.glow && (
        <path d={edgePath} className="lens-glow" fill="none" />
      )}
      {lens.bands.map((b, i) => (
        <path
          key={i}
          d={
            b.half === "source"
              ? `M ${sourceX},${sourceY} L ${midX},${midY}`
              : b.half === "target"
                ? `M ${midX},${midY} L ${targetX},${targetY}`
                : edgePath
          }
          className="lens-band"
          stroke={b.color}
          fill="none"
        />
      ))}
      <BaseEdge id={id} path={edgePath} style={baseStyle} markerEnd={markerEnd} />
      {simPath && <path d={edgePath} className={`sim-path ${simPath.dir} ${simPath.flow}`} />}
      <EdgeLabelRenderer>
        {lens.chip && (
          <div
            className="lens-edge-chip"
            style={{
              transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)`,
              color: lens.chip.color,
              borderColor: lens.chip.color,
            }}
          >
            {lens.chip.text}
          </div>
        )}
        {srcLabel && (
          <div
            className={`edge-iface${selected ? " selected" : ""}${data?.sourceSelected ? " near" : ""}`}
            style={{
              transform: `translate(${srcAnchor.tx}, ${srcAnchor.ty}) translate(${srcLabelX}px, ${srcLabelY}px)`,
            }}
          >
            {srcLabel}
          </div>
        )}
        {tgtLabel && (
          <div
            className={`edge-iface${selected ? " selected" : ""}${data?.targetSelected ? " near" : ""}`}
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

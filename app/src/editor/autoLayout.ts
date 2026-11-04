import dagre from "dagre";
import type { OnopsLink, OnopsNode } from "./topologyStore";
import { isShapeNode } from "./topologyStore";
import { DEVICE_BOX, symbolByKind } from "./symbols";

export type LayoutDirection = "LR" | "TB";

export interface LayoutOptions {
  direction?: LayoutDirection;
  /** Top-left corner the laid-out bbox should be anchored to. Defaults to (0,0). */
  anchor?: { x: number; y: number };
  /** Nodes whose ids are in this set are kept at their current x/y and used
   *  as fixed reference points (incremental layout). */
  fixedIds?: Set<string>;
}

const DEFAULT_NODE_SIZE = 80;
const NODE_SEP = 80;
const RANK_SEP = 120;

export function layoutNodes(
  nodes: OnopsNode[],
  links: OnopsLink[],
  opts: LayoutOptions = {},
): OnopsNode[] {
  const direction = opts.direction ?? "LR";
  const fixed = opts.fixedIds ?? new Set<string>();

  const realNodes = nodes.filter((n) => !isShapeNode(n));
  if (realNodes.length === 0) return nodes;

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: direction, nodesep: NODE_SEP, ranksep: RANK_SEP });
  g.setDefaultEdgeLabel(() => ({}));

  for (const n of realNodes) {
    const size = symbolByKind(n.kind) ? DEVICE_BOX : DEFAULT_NODE_SIZE;
    g.setNode(n.id, { width: size, height: size });
  }
  const realIds = new Set(realNodes.map((n) => n.id));
  for (const l of links) {
    if (realIds.has(l.source) && realIds.has(l.target)) {
      g.setEdge(l.source, l.target);
    }
  }

  dagre.layout(g);

  // Find bbox of computed positions so we can translate to anchor.
  let minX = Infinity;
  let minY = Infinity;
  for (const n of realNodes) {
    const pos = g.node(n.id);
    if (!pos) continue;
    const size = symbolByKind(n.kind) ? DEVICE_BOX : DEFAULT_NODE_SIZE;
    const tlx = pos.x - size / 2;
    const tly = pos.y - size / 2;
    if (tlx < minX) minX = tlx;
    if (tly < minY) minY = tly;
  }
  if (!isFinite(minX)) minX = 0;
  if (!isFinite(minY)) minY = 0;

  // If we have fixed nodes, align the layout so their centroid matches the
  // centroid of where they currently are — incremental adds land near them.
  let dx: number;
  let dy: number;
  if (fixed.size > 0) {
    let curCx = 0, curCy = 0, layoutCx = 0, layoutCy = 0, count = 0;
    for (const n of realNodes) {
      if (!fixed.has(n.id)) continue;
      const pos = g.node(n.id);
      if (!pos) continue;
      curCx += n.x;
      curCy += n.y;
      layoutCx += pos.x;
      layoutCy += pos.y;
      count += 1;
    }
    if (count > 0) {
      curCx /= count;
      curCy /= count;
      layoutCx /= count;
      layoutCy /= count;
      dx = curCx - layoutCx;
      dy = curCy - layoutCy;
    } else {
      const anchor = opts.anchor ?? { x: 0, y: 0 };
      dx = anchor.x - minX;
      dy = anchor.y - minY;
    }
  } else {
    const anchor = opts.anchor ?? { x: 0, y: 0 };
    dx = anchor.x - minX;
    dy = anchor.y - minY;
  }

  return nodes.map((n) => {
    if (isShapeNode(n)) return n;
    if (fixed.has(n.id)) return n;
    const pos = g.node(n.id);
    if (!pos) return n;
    const size = symbolByKind(n.kind) ? DEVICE_BOX : DEFAULT_NODE_SIZE;
    return { ...n, x: pos.x - size / 2 + dx, y: pos.y - size / 2 + dy };
  });
}

/** Centroid of the given nodes (top-left coords). Returns null if empty. */
export function centroidOf(nodes: OnopsNode[]): { x: number; y: number } | null {
  const real = nodes.filter((n) => !isShapeNode(n));
  if (real.length === 0) return null;
  let cx = 0, cy = 0;
  for (const n of real) {
    cx += n.x;
    cy += n.y;
  }
  return { x: cx / real.length, y: cy / real.length };
}

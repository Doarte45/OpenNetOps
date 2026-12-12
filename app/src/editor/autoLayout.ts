import dagre from "@dagrejs/dagre";
import type { OnopsLink, OnopsNode } from "./topologyStore";
import { isShapeNode } from "./topologyStore";
import { DEVICE_BOX } from "../lib/kinds";
import { symbolByKind } from "./symbols";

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

// ---- Placement from position hints (e.g. copied from a reference image) ----

/** A node's approximate centre in some reference frame — typically pixels of
 *  an image the agent was shown. Only relative placement matters; x grows to
 *  the right and y grows downward. */
export interface PositionHint {
  x: number;
  y: number;
}

/** Minimum centre-to-centre distance between two placed nodes. Leaves room
 *  for the 64px symbol plus its label. */
export const MIN_NODE_SEP = 140;
const MIN_SPAN = 360;

function nodeSize(n: OnopsNode): number {
  return symbolByKind(n.kind) ? DEVICE_BOX : DEFAULT_NODE_SIZE;
}

/** Map hint coordinates onto the canvas, preserving the sketch's shape and
 *  aspect ratio. Returns flow-space centres keyed by node id, with the bbox
 *  top-left at (0,0). The scale makes the closest pair about MIN_NODE_SEP
 *  apart, clamped so a single cramped pair can't blow the whole diagram up
 *  (or a sparse one collapse it); `separate` fixes what clamping leaves. */
export function scaleHints(hints: Map<string, PositionHint>): Map<string, PositionHint> {
  const pts = [...hints.entries()];
  const out = new Map<string, PositionHint>();
  if (pts.length === 0) return out;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [, p] of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const span = Math.max(maxX - minX, maxY - minY);
  if (span <= 0) {
    // Every hint on the same spot: nothing to preserve. Stack them and let
    // separate() spread them out.
    for (const [id] of pts) out.set(id, { x: 0, y: 0 });
    return out;
  }
  let dmin = Infinity;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = Math.hypot(pts[i][1].x - pts[j][1].x, pts[i][1].y - pts[j][1].y);
      if (d > 0 && d < dmin) dmin = d;
    }
  }
  const maxSpan = Math.max(600, 400 * Math.sqrt(pts.length));
  let scale = isFinite(dmin) ? MIN_NODE_SEP / dmin : MIN_SPAN / span;
  scale = Math.min(Math.max(scale, MIN_SPAN / span), maxSpan / span);
  for (const [id, p] of pts) {
    out.set(id, { x: (p.x - minX) * scale, y: (p.y - minY) * scale });
  }
  return out;
}

/** Push apart any pair of centres closer than `minSep`, moving only ids in
 *  `movable`. Small nudges along the line between the two nodes, so the
 *  overall shape survives. Mutates `centres`. */
export function separate(
  centres: Map<string, PositionHint>,
  movable: Set<string>,
  minSep = MIN_NODE_SEP,
): void {
  const ids = [...centres.keys()];
  for (let iter = 0; iter < 100; iter++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i], b = ids[j];
        const ma = movable.has(a), mb = movable.has(b);
        if (!ma && !mb) continue;
        const pa = centres.get(a)!, pb = centres.get(b)!;
        let dx = pb.x - pa.x, dy = pb.y - pa.y;
        let d = Math.hypot(dx, dy);
        if (d >= minSep - 0.5) continue;
        if (d < 1e-6) {
          // Coincident: pick a deterministic direction per pair.
          const angle = ((i * 7 + j * 13) % 16) * (Math.PI / 8);
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          d = 1;
        }
        const push = minSep - d;
        const ux = dx / d, uy = dy / d;
        const share = ma && mb ? push / 2 : push;
        if (ma) centres.set(a, { x: pa.x - ux * share, y: pa.y - uy * share });
        if (mb) centres.set(b, { x: pb.x + ux * share, y: pb.y + uy * share });
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/** Lay out nodes using position hints where given. Hinted nodes keep the
 *  hints' shape (scaled to canvas spacing and de-overlapped); un-hinted
 *  nodes are placed by dagre around them. With no hints at all this is just
 *  `layoutNodes`. The result's bbox top-left sits at `opts.anchor`. */
export function layoutWithHints(
  nodes: OnopsNode[],
  links: OnopsLink[],
  hints: Map<string, PositionHint>,
  opts: { direction?: LayoutDirection; anchor?: { x: number; y: number } } = {},
): OnopsNode[] {
  const real = nodes.filter((n) => !isShapeNode(n));
  const realIds = new Set(real.map((n) => n.id));
  const usable = new Map([...hints].filter(([id]) => realIds.has(id)));
  if (usable.size === 0) return layoutNodes(nodes, links, opts);

  const centres = scaleHints(usable);
  separate(centres, new Set(centres.keys()));
  const byId = new Map(real.map((n) => [n.id, n]));
  let placed = nodes.map((n) => {
    const c = centres.get(n.id);
    if (!c) return n;
    const size = nodeSize(n);
    return { ...n, x: c.x - size / 2, y: c.y - size / 2 };
  });

  const unhinted = real.filter((n) => !centres.has(n.id));
  if (unhinted.length > 0) {
    // Dagre the rest, pinned around the hinted nodes, then nudge them clear.
    placed = layoutNodes(placed, links, {
      direction: opts.direction,
      fixedIds: new Set(centres.keys()),
    });
    const all = new Map<string, PositionHint>();
    for (const n of placed) {
      if (!realIds.has(n.id)) continue;
      const size = nodeSize(byId.get(n.id)!);
      all.set(n.id, { x: n.x + size / 2, y: n.y + size / 2 });
    }
    separate(all, new Set(unhinted.map((n) => n.id)));
    placed = placed.map((n) => {
      const c = all.get(n.id);
      if (!c || centres.has(n.id)) return n;
      const size = nodeSize(n);
      return { ...n, x: c.x - size / 2, y: c.y - size / 2 };
    });
  }

  // Anchor the bbox top-left.
  const anchor = opts.anchor ?? { x: 0, y: 0 };
  let minX = Infinity, minY = Infinity;
  for (const n of placed) {
    if (!realIds.has(n.id)) continue;
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
  }
  const dx = anchor.x - minX, dy = anchor.y - minY;
  return placed.map((n) => (realIds.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n));
}

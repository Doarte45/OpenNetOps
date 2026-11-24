import type { NodeChange } from "@xyflow/react";

/** Rendered size of a canvas node, as React Flow measured it. */
export type MeasuredSize = { width: number; height: number };

/**
 * Folds React Flow `dimensions` changes into a map of measured node sizes.
 *
 * Since React Flow 12, a controlled flow owns its nodes' `measured` field:
 * React Flow reads sizes back from the nodes it is given, and a node passed
 * in without them counts as unmeasured (hidden, and ignored by fitView and
 * bounds). The canvas rebuilds its nodes from the topology store on every
 * change, so it keeps the measured sizes here and re-attaches them.
 *
 * Returns `prev` unchanged (same reference) when nothing changed, so it can
 * be used directly in a state updater without forcing a re-render.
 */
export function applyDimensionChanges(
  prev: Record<string, MeasuredSize>,
  changes: Iterable<NodeChange>,
): Record<string, MeasuredSize> {
  let next: Record<string, MeasuredSize> | null = null;
  for (const c of changes) {
    // Skip NodeResizer's own estimates (`resizing` set): they come from the
    // pointer, not the DOM, and a text node never renders narrower than its
    // text. The resized node's real size follows from the ResizeObserver.
    if (c.type === "dimensions" && c.dimensions && c.resizing === undefined) {
      const cur = (next ?? prev)[c.id];
      const { width, height } = c.dimensions;
      if (cur && cur.width === width && cur.height === height) continue;
      next ??= { ...prev };
      next[c.id] = { width, height };
    } else if (c.type === "remove" && (next ?? prev)[c.id]) {
      next ??= { ...prev };
      delete next[c.id];
    }
  }
  return next ?? prev;
}

/** Drops sizes of nodes that are no longer on the canvas (deleted, replaced
 *  by opening another file, or the shape-drawing preview). Returns `prev`
 *  when nothing was dropped. */
export function pruneMeasured(
  prev: Record<string, MeasuredSize>,
  ids: Iterable<string>,
): Record<string, MeasuredSize> {
  const keep = new Set(ids);
  const stale = Object.keys(prev).filter((id) => !keep.has(id));
  if (stale.length === 0) return prev;
  const next = { ...prev };
  for (const id of stale) delete next[id];
  return next;
}

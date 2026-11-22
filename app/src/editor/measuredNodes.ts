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
    if (c.type === "dimensions" && c.dimensions) {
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

/** Fields of a React Flow node/edge compared one level deep rather than by
 *  reference, because the canvas rebuilds them as fresh objects every time. */
const NESTED = new Set(["data", "position", "measured"]);

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every(
    (k) => Object.prototype.hasOwnProperty.call(b, k) && Object.is((a as never)[k], (b as never)[k]),
  );
}

/** Whether two rebuilt nodes/edges describe the same thing. */
export function sameFlowItem(a: object, b: object): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    const av = (a as never)[k];
    const bv = (b as never)[k];
    return NESTED.has(k) ? shallowEqual(av, bv) : Object.is(av, bv);
  });
}

/**
 * Swaps freshly built nodes/edges for the previous objects wherever nothing
 * changed. React Flow skips re-rendering a node or edge whose object is the
 * same as last time, so while one device is dragged only that device (and
 * its links) re-render instead of the whole canvas. Returns the previous
 * array itself when no item changed.
 */
export function reuseStable<T extends { id: string }>(prev: readonly T[], next: T[]): T[] {
  const byId = new Map(prev.map((item) => [item.id, item]));
  let changed = prev.length !== next.length;
  const out = next.map((item, i) => {
    const old = byId.get(item.id);
    if (old && sameFlowItem(old, item)) {
      if (prev[i] !== old) changed = true;
      return old;
    }
    changed = true;
    return item;
  });
  return changed ? out : (prev as T[]);
}

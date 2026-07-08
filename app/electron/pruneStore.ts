// Retention caps for the persisted history stores (ONO3-08). Both stores are
// single JSON files rewritten in full on every save, so unbounded growth makes
// every save and every startup hydration slower forever. Per topology we keep
// the newest N records and evict the oldest.
export const MAX_OPERATIONS_PER_TOPOLOGY = 200;
export const MAX_CHAT_SESSIONS_PER_TOPOLOGY = 50;

/**
 * Per topologyPath group, keep the `cap` newest items by `getTimestamp` and
 * evict the rest. Survivors keep their original array order. A `null` path is
 * treated as its own group defensively — the renderer never persists
 * null-path records, but a legacy or hand-edited file might contain them.
 *
 * Equal timestamps tie-break toward later array positions (later = more
 * recently written).
 *
 * Returns `changed: false` (with the same array reference) when nothing was
 * evicted, so callers can skip the disk write.
 */
export function pruneByTopologyPath<T>(
  items: T[],
  getPath: (item: T) => string | null,
  getTimestamp: (item: T) => number,
  cap: number,
): { items: T[]; changed: boolean } {
  const groups = new Map<string | null, number[]>();
  items.forEach((item, idx) => {
    const path = getPath(item);
    const group = groups.get(path);
    if (group) group.push(idx);
    else groups.set(path, [idx]);
  });

  const evicted = new Set<number>();
  for (const indices of groups.values()) {
    if (indices.length <= cap) continue;
    // Oldest first; equal timestamps keep the later array position.
    const oldestFirst = [...indices].sort(
      (a, b) => getTimestamp(items[a]) - getTimestamp(items[b]) || a - b,
    );
    for (const idx of oldestFirst.slice(0, indices.length - cap)) {
      evicted.add(idx);
    }
  }

  if (evicted.size === 0) return { items, changed: false };
  return { items: items.filter((_, idx) => !evicted.has(idx)), changed: true };
}

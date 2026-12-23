/** The rules for Node names. A name addresses its Device in commands and in
 *  the agent's tools, so no two Nodes may share one, ignoring case. */

interface Named {
  name: string;
}

/** The node `name` refers to: an exact match, else one ignoring case. */
export function findNodeByName<N extends Named>(nodes: readonly N[], name: string): N | undefined {
  const lower = name.toLowerCase();
  return nodes.find((n) => n.name === name) ?? nodes.find((n) => n.name.toLowerCase() === lower);
}

/** The first name in `names` that repeats an earlier one, or undefined. */
export function firstDuplicateName(names: readonly string[]): string | undefined {
  const seen = new Set<string>();
  return names.find((name) => {
    const lower = name.toLowerCase();
    if (seen.has(lower)) return true;
    seen.add(lower);
    return false;
  });
}

/** `${base}${n}` for the first n >= start that no existing node uses, e.g.
 *  Router3 when Router1 and Router2 exist. */
export function uniqueNodeName(base: string, start: number, existing: readonly Named[]): string {
  const taken = new Set(existing.map((n) => n.name.toLowerCase()));
  let i = start;
  while (taken.has(`${base}${i}`.toLowerCase())) i += 1;
  return `${base}${i}`;
}

/** The name for a copy of a node called `name`: the same if it is free, else
 *  the next free number (Router3 -> Router4, core -> core2). */
export function copyNodeName(name: string, existing: readonly Named[]): string {
  if (!findNodeByName(existing, name)) return name;
  const m = /^(.*?)(\d+)$/.exec(name);
  return m ? uniqueNodeName(m[1], parseInt(m[2], 10) + 1, existing) : uniqueNodeName(name, 2, existing);
}

export type RenameOutcome =
  /** `name` is the name as stored; `changed` is false if it already was. */
  | { ok: true; name: string; changed: boolean }
  | { ok: false; reason: "missing" | "empty" }
  | { ok: false; reason: "taken"; by: string };

/** Whether the node `id` may be called `name`. */
export function planRename(
  nodes: readonly (Named & { id: string })[],
  id: string,
  name: string,
): RenameOutcome {
  const node = nodes.find((n) => n.id === id);
  if (!node) return { ok: false, reason: "missing" };
  const next = name.trim();
  if (next === node.name) return { ok: true, name: next, changed: false };
  if (!next) return { ok: false, reason: "empty" };
  const clash = findNodeByName(nodes.filter((n) => n.id !== id), next);
  if (clash) return { ok: false, reason: "taken", by: clash.name };
  return { ok: true, name: next, changed: true };
}

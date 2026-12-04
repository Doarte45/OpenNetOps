import { nextInterfaceName } from "./interfaces";

export interface StructuralNodeLike {
  id: string;
  name: string;
  kind: string;
  netops?: { vendor?: string };
  gns3?: unknown;
  shape?: unknown;
}

export interface InterfaceLinkLike {
  source: string;
  target: string;
  source_interface?: string;
  target_interface?: string;
}

/** True when two node lists are structurally identical (only x/y positions may differ). */
export function nodesStructurallyEqual<N extends StructuralNodeLike>(prev: N[], next: N[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.kind !== b.kind ||
      a.netops !== b.netops ||
      a.gns3 !== b.gns3 ||
      a.shape !== b.shape
    ) {
      return false;
    }
  }
  return true;
}

/** Walk `links` in order and bump any interface name that would collide with
 *  one already in use on the same node. Reuses untouched link objects when no
 *  collision occurs. */
export function dedupeLinkInterfaces<N extends StructuralNodeLike, L extends InterfaceLinkLike>(
  nodes: N[],
  links: L[],
): L[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const takenByNode = new Map<string, Set<string>>();
  const bucket = (id: string): Set<string> => {
    let set = takenByNode.get(id);
    if (!set) {
      set = new Set();
      takenByNode.set(id, set);
    }
    return set;
  };
  let changed = false;
  const out = links.map((l) => {
    let src = l.source_interface;
    let tgt = l.target_interface;
    if (src) {
      const taken = bucket(l.source);
      if (taken.has(src)) {
        const vendor = nodeById.get(l.source)?.netops?.vendor ?? "";
        src = nextInterfaceName(vendor, [...taken]);
      }
      taken.add(src);
    }
    if (tgt) {
      const taken = bucket(l.target);
      if (taken.has(tgt)) {
        const vendor = nodeById.get(l.target)?.netops?.vendor ?? "";
        tgt = nextInterfaceName(vendor, [...taken]);
      }
      taken.add(tgt);
    }
    if (src === l.source_interface && tgt === l.target_interface) return l;
    changed = true;
    return { ...l, source_interface: src, target_interface: tgt };
  });
  return changed ? out : links;
}

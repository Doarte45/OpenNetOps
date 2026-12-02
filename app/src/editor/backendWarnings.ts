import { create } from "zustand";
import type { OnopsNode } from "./topologyStore";
import type { TopologyWarning } from "../lib/sidecar";

/** What a Device's backend warnings depend on: its name and netops block. */
function basisOf(node: Pick<OnopsNode, "name" | "netops">): string {
  return JSON.stringify([node.name, node.netops ?? null]);
}

interface BackendWarningsState {
  /** Latest structured warnings returned by the sidecar's /topology
   *  validation. Drives readiness badges and the validation panel. */
  warnings: TopologyWarning[];
  /** Each Device's basis (by id) as it was when those warnings were made. */
  basis: Record<string, string>;
  /** Store a response, with the nodes of the Topology it was computed for. */
  setWarnings(warnings: TopologyWarning[], nodes: OnopsNode[]): void;
}

export const useBackendWarnings = create<BackendWarningsState>((set) => ({
  warnings: [],
  basis: {},
  setWarnings(warnings, nodes) {
    set({ warnings, basis: Object.fromEntries(nodes.map((n) => [n.id, basisOf(n)])) });
  },
}));

/** The warnings that still describe `node`: those about it are dropped while
 *  it has changed since they were made, so a reply to an older edit never
 *  shows next to the local checks for the newer one. Warnings about other
 *  Devices, or none, pass through. */
export function currentWarnings(
  node: OnopsNode,
  { warnings, basis }: Pick<BackendWarningsState, "warnings" | "basis">,
): TopologyWarning[] {
  if (basis[node.id] === basisOf(node)) return warnings;
  return warnings.filter((w) => w.node_id !== node.id && !(w.node_name && w.node_name === node.name));
}

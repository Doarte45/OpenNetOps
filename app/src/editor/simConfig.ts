import { useTopology } from "./topologyStore";

/** Store a Simulated device's configuration on its Node after a commit, so
 *  it is saved with the Topology. Not an undoable edit: it is the result of
 *  an Operation, recorded in the operation history. */
export function saveSimConfig(device: string, config: string[]): void {
  const s = useTopology.getState();
  const node = s.nodes.find((n) => n.name === device);
  if (node?.netops) s.updateNetops(node.id, { sim_config: config }, { recordHistory: false });
}

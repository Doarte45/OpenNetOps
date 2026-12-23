import { useTopology, type OnopsNode, type TopologyState } from "./topologyStore";

/** Store a Simulated device's configuration on its Node after a commit, so
 *  it is saved with the Topology. Not an undoable edit: it is the result of
 *  an Operation, recorded in the operation history. Undo and redo restore
 *  whole Nodes, so the copies of the Device they hold get the commit too. A
 *  copy with another Vendor (a configuration is in its Vendor's language) or
 *  living in GNS3 keeps what it has. */
export function saveSimConfig(device: string, config: string[]): void {
  const s = useTopology.getState();
  const node = s.nodes.find((n) => n.name === device);
  if (!node?.netops) return;
  const { vendor } = node.netops;
  const isCopy = (n: OnopsNode) => n.id === node.id && n.netops?.vendor === vendor && !n.gns3;
  const withCommit = (stack: TopologyState["past"]) =>
    stack.map((snap) =>
      snap.nodes.some(isCopy)
        ? {
            ...snap,
            nodes: snap.nodes.map((n) =>
              isCopy(n) ? { ...n, netops: { ...n.netops!, sim_config: config } } : n,
            ),
          }
        : snap,
    );
  s.updateNetops(node.id, { sim_config: config }, { recordHistory: false });
  useTopology.setState({ past: withCommit(s.past), future: withCommit(s.future) });
}

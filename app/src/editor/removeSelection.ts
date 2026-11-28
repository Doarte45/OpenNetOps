import { useTopology } from "./topologyStore";

/** Delete or cut the selection (`remove`) once `ask` agrees to removing its
 *  nodes — e.g. confirmGns3Removal, which may open a dialog.
 *
 *  Unlike the native confirm() this replaces, the dialog doesn't freeze the
 *  app, so the topology can change while it's open. On yes, the asked-about
 *  items still on the canvas are selected again first, so `remove` acts on
 *  exactly what the user agreed to. */
export async function removeSelectionAfter(
  ask: (nodeIds: string[]) => Promise<boolean>,
  remove: () => void,
): Promise<void> {
  const asked = useTopology.getState().selection;
  if (asked.length === 0) return;
  if (!(await ask(asked.filter((x) => x.kind === "node").map((x) => x.id)))) return;
  const s = useTopology.getState();
  if (s.selection !== asked) {
    const nodeIds = new Set(s.nodes.map((n) => n.id));
    const linkIds = new Set(s.links.map((l) => l.id));
    s.setSelection(asked.filter((x) => (x.kind === "node" ? nodeIds : linkIds).has(x.id)));
  }
  remove();
}

import { beforeEach, describe, expect, it, vi } from "vitest";
import { removeSelectionAfter } from "./removeSelection";
import { useTopology, type OnopsNode } from "./topologyStore";

const node = (id: string): OnopsNode => ({ id, name: id, kind: "router", node_type: "router", x: 0, y: 0 });
const ids = () => useTopology.getState().nodes.map((n) => n.id);

beforeEach(() => {
  useTopology.getState().newProject();
  useTopology.setState({
    nodes: ["A", "B", "C"].map(node),
    links: [{ id: "L1", source: "A", target: "B" }],
    selection: [
      { kind: "node", id: "A" },
      { kind: "node", id: "B" },
    ],
  });
});

/** An ask whose answer the test gives later, like an open dialog. */
function deferredAsk() {
  let answer!: (ok: boolean) => void;
  const ask = vi.fn((_ids: string[]) => new Promise<boolean>((r) => (answer = r)));
  return { ask, answer: (ok: boolean) => answer(ok) };
}

describe("removeSelectionAfter", () => {
  it("asks about the selected nodes and removes them on yes", async () => {
    const ask = vi.fn(async () => true);
    await removeSelectionAfter(ask, useTopology.getState().removeSelected);
    expect(ask).toHaveBeenCalledWith(["A", "B"]);
    expect(ids()).toEqual(["C"]);
  });

  it("removes nothing on no", async () => {
    await removeSelectionAfter(async () => false, useTopology.getState().removeSelected);
    expect(ids()).toEqual(["A", "B", "C"]);
  });

  it("does not remove anything before the answer", async () => {
    const { ask, answer } = deferredAsk();
    const done = removeSelectionAfter(ask, useTopology.getState().removeSelected);
    await Promise.resolve();
    expect(ids()).toEqual(["A", "B", "C"]);
    answer(true);
    await done;
    expect(ids()).toEqual(["C"]);
  });

  it("removes what was asked about even if the selection changed meanwhile", async () => {
    const { ask, answer } = deferredAsk();
    const done = removeSelectionAfter(ask, useTopology.getState().removeSelected);
    useTopology.getState().setSelection([{ kind: "node", id: "C" }]);
    useTopology.setState((s) => ({ nodes: s.nodes.filter((n) => n.id !== "B") })); // B went away
    answer(true);
    await done;
    expect(ids()).toEqual(["C"]);
  });

  it("does not ask with nothing selected", async () => {
    useTopology.getState().clearSelection();
    const ask = vi.fn(async () => true);
    const remove = vi.fn();
    await removeSelectionAfter(ask, remove);
    expect(ask).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});

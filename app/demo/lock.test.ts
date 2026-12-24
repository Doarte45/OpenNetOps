import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTopology } from "../src/editor/topologyStore";
import { lockEditing } from "./lock";

vi.mock("../src/ui/notify", () => ({ notify: vi.fn() }));

describe("the demo's locked canvas", () => {
  const s = useTopology.getState;
  const node = (id: string) => ({ id, name: id, kind: "router", node_type: "router", x: 0, y: 0 });

  beforeEach(() => {
    s().addNodesAndLinks([node("a"), node("b")], []);
    lockEditing();
  });

  it("refuses renames and new links without changing anything", () => {
    const { nodes, links, past } = s();
    expect(s().renameNode("a", "c").ok).toBe(false);
    expect(s().connect([{ source: "a", target: "b" }])).toEqual([]);
    expect(s()).toMatchObject({ nodes, links, past });
    expect(s().nodes).toBe(nodes);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { useTopology } from "../src/editor/topologyStore";
import { useNotifications } from "../src/ui/notify";
import { lockEditing } from "./lock";

const node = (name: string) =>
  ({ id: name, name, position: { x: 0, y: 0 }, netops: { vendor: "vyos", mgmt_ip: "", tags: [], simulated: true } }) as never;

describe("the demo's view-only canvas", () => {
  beforeEach(() => {
    useTopology.getState().newProject();
    useTopology.getState().addNode(node("R1"));
    lockEditing();
    useNotifications.setState({ toasts: [] });
  });

  it("refuses a structural change with a toast", () => {
    useTopology.getState().addNode(node("R2"));
    useTopology.getState().removeNode("R1");
    expect(useTopology.getState().nodes.map((n) => n.id)).toEqual(["R1"]);
    // One toast: a repeat refreshes it rather than stacking.
    expect(useNotifications.getState().toasts.map((t) => t.message)).toEqual([expect.stringContaining("desktop app")]);
  });

  it("lets the Operation runner store a commit, history-free, and nothing else", () => {
    useTopology.getState().updateNetops("R1", { sim_config: ["set x"] }, { recordHistory: false });
    useTopology.getState().updateNetops("R1", { vendor: "cisco_ios" });
    const r1 = useTopology.getState().nodes.find((n) => n.id === "R1")!;
    expect(r1.netops?.sim_config).toEqual(["set x"]);
    expect(r1.netops?.vendor).toBe("vyos");
  });

  it("keeps only the select and pan tools", () => {
    useTopology.getState().setToolMode("pan");
    useTopology.getState().setToolMode("link");
    expect(useTopology.getState().toolMode).toBe("pan");
  });
});

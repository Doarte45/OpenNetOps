import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTopology } from "./topologyStore";

function addDevice(name: string) {
  useTopology.getState().addNode({
    id: name,
    name,
    position: { x: 0, y: 0 },
    netops: { vendor: "vyos", mgmt_ip: "", tags: [], simulated: true },
  } as never);
}

describe("Inspector edit coalescing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTopology.getState().newProject();
    addDevice("r1");
  });

  it("records one undo entry for a burst of keystrokes in one field", () => {
    const s = useTopology.getState;
    const before = s().past.length;
    for (const ip of ["1", "10", "10.", "10.0"]) {
      s().updateNetops("r1", { mgmt_ip: ip }, { coalesceKey: "r1:mgmt_ip" });
      vi.advanceTimersByTime(200);
    }
    expect(s().past.length).toBe(before + 1);
    s().undo();
    expect(s().nodes[0].netops?.mgmt_ip).toBe("");
  });

  it("starts a new entry for a different field or after a pause", () => {
    const s = useTopology.getState;
    const before = s().past.length;
    s().updateNetops("r1", { mgmt_ip: "1" }, { coalesceKey: "r1:mgmt_ip" });
    s().updateNetops("r1", { tags: ["a"] }, { coalesceKey: "r1:tags" });
    vi.advanceTimersByTime(5000);
    s().updateNetops("r1", { tags: ["ab"] }, { coalesceKey: "r1:tags" });
    expect(s().past.length).toBe(before + 3);
  });
});

describe("link tool", () => {
  it("closes the inspector on entering link mode, and keeps a pending end while in it", () => {
    const s = useTopology.getState;
    s().newProject();
    s().addNode({ id: "a", name: "A", kind: "router", node_type: "router", x: 0, y: 0 });
    expect(s().selection).toEqual([{ kind: "node", id: "a" }]);
    s().setToolMode("link");
    expect(s().selection).toEqual([]);
    s().setLinkSource("a");
    s().setToolMode("link"); // re-selecting the tool doesn't drop the pending end
    expect(s().linkSourceId).toBe("a");
    s().setToolMode("select");
    expect(s().linkSourceId).toBeNull();
  });
});

describe("console-only OS", () => {
  it("drops an SSH choice it can't use, so it falls back to its console", () => {
    const s = useTopology.getState;
    s().newProject();
    s().addNode({ id: "p", name: "P", kind: "computer", node_type: "vpcs", x: 0, y: 0, netops: { vendor: "vyos", mgmt_ip: "", transport: "ssh" } });
    s().updateNetops("p", { vendor: "vpcs" });
    expect(s().nodes[0].netops?.transport).toBeUndefined();
  });
});

describe("simulated Cisco ports", () => {
  it("renames a router's links to the 7200's ports when it becomes a simulated Cisco, and back", () => {
    const s = useTopology.getState;
    s().newProject();
    const net = (vendor: string) => ({ vendor, mgmt_ip: "", simulated: true });
    s().addNodesAndLinks(
      [
        { id: "a", name: "A", kind: "router", node_type: "router", x: 0, y: 0, netops: net("vyos") },
        { id: "b", name: "B", kind: "router", node_type: "router", x: 0, y: 0, netops: net("vyos") },
      ],
      [
        { id: "l1", source: "a", target: "b", source_interface: "eth0", target_interface: "eth0" },
        { id: "l2", source: "a", target: "b", source_interface: "eth1", target_interface: "eth1" },
      ],
    );
    const ports = () => s().links.map((l) => l.source_interface);
    s().updateNetops("a", { vendor: "cisco_ios" });
    expect(ports()).toEqual(["FastEthernet0/0", "FastEthernet1/0"]);
    s().updateNetops("a", { simulated: false });
    expect(ports()).toEqual(["GigabitEthernet0/0", "GigabitEthernet0/1"]);
  });
});

describe("renameNode", () => {
  const s = useTopology.getState;
  beforeEach(() => {
    s().newProject();
    addDevice("R1");
    addDevice("R2");
  });

  it("trims the name and is one undo step", () => {
    const before = s().past.length;
    expect(s().renameNode("R1", " core ")).toEqual({ ok: true, name: "core", changed: true });
    expect(s().nodes[0].name).toBe("core");
    expect(s().past.length).toBe(before + 1);
    s().undo();
    expect(s().nodes[0].name).toBe("R1");
  });

  it("refuses a taken or empty name, ignoring case, and records nothing", () => {
    const { nodes, past } = s();
    expect(s().renameNode("R1", "r2")).toEqual({ ok: false, reason: "taken", by: "R2" });
    expect(s().renameNode("R1", "  ")).toEqual({ ok: false, reason: "empty" });
    expect(s().renameNode("nope", "x")).toEqual({ ok: false, reason: "missing" });
    expect(s().renameNode("R1", "R1")).toEqual({ ok: true, name: "R1", changed: false });
    expect(s().nodes).toBe(nodes);
    expect(s().past).toBe(past);
  });

  it("lets a node change the case of its own name", () => {
    expect(s().renameNode("R1", "r1")).toMatchObject({ ok: true, changed: true });
  });
});

describe("connect", () => {
  const s = useTopology.getState;
  beforeEach(() => {
    s().newProject();
    addDevice("R1");
    addDevice("R2");
  });

  it("adds the links that fit as one undo step and says why others don't", () => {
    const before = s().past.length;
    const outcomes = s().connect([
      { source: "R1", target: "R2", source_handle: "r" },
      { source: "R1", target: "R1" },
      { source: "R1", target: "R2" },
    ]);
    expect(outcomes.map((o) => o.ok)).toEqual([true, false, true]);
    expect(s().links).toMatchObject([
      { source_interface: "eth0", target_interface: "eth0", source_handle: "r" },
      { source_interface: "eth1", target_interface: "eth1" },
    ]);
    expect(s().past.length).toBe(before + 1);
    s().undo();
    expect(s().links).toEqual([]);
  });

  it("records nothing when every link is refused", () => {
    const { past } = s();
    s().connect([{ source: "R1", target: "R1" }]);
    expect(s().past).toBe(past);
  });
});

describe("paste", () => {
  it("gives copies names that are free, ignoring case", () => {
    const s = useTopology.getState;
    s().newProject();
    addDevice("Router3");
    s().copySelection();
    addDevice("router4");
    s().pasteClipboard(null);
    expect(s().nodes.map((n) => n.name)).toEqual(["Router3", "router4", "Router5"]);
  });
});

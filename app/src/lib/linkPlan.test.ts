import { describe, expect, it } from "vitest";
import type { OnopsLink, OnopsNode } from "../types/topology";
import { planLinks } from "./linkPlan";

const base = { kind: "router", node_type: "router", x: 0, y: 0 };
const vyos = (id: string): OnopsNode => ({ ...base, id, name: id, netops: { vendor: "vyos", mgmt_ip: "" } });
const gns3 = (id: string, ports: string[], node_id = `g-${id}`): OnopsNode => ({
  ...vyos(id),
  gns3: {
    project_id: "P",
    node_id,
    template_id: "T",
    ports: ports.map((name, i) => ({ name, adapter_number: i, port_number: 0 })),
  },
});
const ports = (outcomes: ReturnType<typeof planLinks>) =>
  outcomes.map((o) => (o.ok ? [o.link.source_interface, o.link.target_interface] : o.reason));

describe("planLinks", () => {
  it("gives each link the next free port, counting the links before it", () => {
    const existing: OnopsLink[] = [{ id: "l0", source: "a", target: "z", source_interface: "eth0" }];
    const link = { source: "a", target: "b" };
    expect(ports(planLinks([link, link], [vyos("a"), vyos("b")], existing))).toEqual([
      ["eth1", "eth0"],
      ["eth2", "eth1"],
    ]);
  });

  it("swaps a taken interface for the next free one outside GNS3", () => {
    const link = { source: "a", target: "b", source_interface: "eth5" };
    expect(ports(planLinks([link, link], [vyos("a"), vyos("b")], []))).toEqual([
      ["eth5", "eth0"],
      ["eth0", "eth1"],
    ]);
  });

  it("uses only a GNS3 node's real, free ports", () => {
    const nodes = [gns3("a", ["e0", "e1"]), vyos("b")];
    const outcomes = planLinks(
      [
        { source: "a", target: "b", source_interface: "e9" },
        { source: "a", target: "b", source_interface: "e1" },
        { source: "a", target: "b", source_interface: "e1" },
        { source: "a", target: "b" },
        { source: "a", target: "b" },
      ],
      nodes,
      [],
    );
    // A refused link takes no port on its other end.
    expect(ports(outcomes)).toEqual(["no_such_port", ["e1", "eth0"], "port_in_use", ["e0", "eth1"], "no_free_port"]);
    expect(outcomes[0]).toMatchObject({ port: "e9", ports: ["e0", "e1"] });
    expect(outcomes[4]).toMatchObject({ count: 2 });
  });

  it("leaves the port to the GNS3 sync while the node is being created", () => {
    expect(ports(planLinks([{ source: "a", target: "b" }], [gns3("a", [], ""), vyos("b")], []))).toEqual([
      [undefined, "eth0"],
    ]);
  });

  it("names ports by OS on a GNS3 node with no port list", () => {
    expect(ports(planLinks([{ source: "a", target: "b" }], [gns3("a", []), vyos("b")], []))).toEqual([
      ["eth0", "eth0"],
    ]);
  });

  it("refuses unknown nodes, self-loops and annotations", () => {
    const text: OnopsNode = { ...base, id: "t", name: "Text", shape: { kind: "text", width: 1, height: 1 } };
    const outcomes = planLinks(
      [
        { source: "x", target: "a" },
        { source: "a", target: "x" },
        { source: "a", target: "a" },
        { source: "a", target: "t" },
      ],
      [vyos("a"), text],
      [],
    );
    expect(outcomes).toMatchObject([
      { reason: "missing", end: "source" },
      { reason: "missing", end: "target" },
      { reason: "self" },
      { reason: "annotation", node: { name: "Text" } },
    ]);
  });
});

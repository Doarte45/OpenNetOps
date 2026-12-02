import { describe, expect, it } from "vitest";
import { viewFor } from "./simPathLens";
import { describePath, type SimPath } from "../lib/simPath";
import type { OnopsLink, OnopsNode } from "./topologyStore";

// PC1 —eth0/e1— SW1 (unmanaged) —e0/eth0— R1 —eth1/eth0— PC3
const node = (id: string, device = true): OnopsNode => ({
  id, name: id.toUpperCase(), kind: device ? "router" : "switch", node_type: "x", x: 0, y: 0,
  netops: device ? { vendor: "vyos", mgmt_ip: "", simulated: true } : undefined,
});
const nodes = [node("pc1"), node("sw1", false), node("r1"), node("pc3")];
const link = (id: string, source: string, si: string, target: string, ti: string): OnopsLink => ({
  id, source, target, source_interface: si, target_interface: ti,
});
const links = [
  link("a", "pc1", "eth0", "sw1", "e1"),
  link("b", "r1", "eth0", "sw1", "e0"), // drawn from the router towards the switch
  link("c", "r1", "eth1", "pc3", "eth0"),
];
const hop = (from: string, from_iface: string, to: string, to_iface: string) => ({ from, from_iface, to, to_iface });
const FWD = [hop("PC1", "eth0", "R1", "eth0"), hop("R1", "eth1", "PC3", "eth0")];
const BACK = [hop("PC3", "eth0", "R1", "eth1"), hop("R1", "eth0", "PC1", "eth0")];

const path = (over: Partial<SimPath> = {}): SimPath => ({
  source: "PC1", destination: "10.0.2.10", command: "ping",
  forward: { hops: FWD, outcome: "reached", at: "PC3", outside: null },
  reverse: { hops: BACK, outcome: "reached", at: "PC1", outside: null },
  ...over,
});

describe("a path on the canvas", () => {
  it("follows a hop through an unmanaged switch, flowing the way traffic went", () => {
    const v = viewFor(path(), nodes, links);
    expect(v.links).toEqual({
      a: { dir: "forward", flow: "st" }, // PC1 → switch
      b: { dir: "forward", flow: "ts" }, // switch → R1, against the link's drawing
      c: { dir: "forward", flow: "st" },
    });
    expect(v.badges).toEqual({});
  });

  it("draws the reply's own way back only where it differs, and marks where it died", () => {
    const v = viewFor(
      path({ reverse: { hops: [], outcome: "no_route", at: "PC3", outside: null } }),
      nodes,
      links,
    );
    expect(Object.values(v.links).every((l) => l.dir === "forward")).toBe(true);
    expect(v.badges).toEqual({ pc3: "reply: no route" });
  });

  it("marks where the forward path stopped", () => {
    const v = viewFor(
      path({ forward: { hops: FWD.slice(0, 1), outcome: "no_route", at: "R1", outside: null }, reverse: null }),
      nodes,
      links,
    );
    expect(Object.keys(v.links).sort()).toEqual(["a", "b"]);
    expect(v.badges).toEqual({ r1: "no route" });
  });
});

describe("describePath", () => {
  it("says how far it got", () => {
    expect(describePath(path())).toBe("PC1 → 10.0.2.10 · reached PC3");
    expect(describePath(path({ reverse: { hops: [], outcome: "no_route", at: "PC3", outside: null } }))).toBe(
      "PC1 → 10.0.2.10 · reply lost at PC3 (no route)",
    );
    expect(
      describePath(path({ forward: { hops: [], outcome: "left_simulation", at: "R1", outside: "Core" }, reverse: null })),
    ).toBe("PC1 → 10.0.2.10 · leaves the simulation at Core");
  });
});

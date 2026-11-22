import { describe, expect, it } from "vitest";
import type { OnopsLink, OnopsNode } from "../editor/topologyStore";
import { runChecks, sameSubnet } from "./checks";
import type { DeviceFacts, DeviceResult, IfaceFact, OspfIfaceFact, OspfNeighborFact } from "./types";

const node = (id: string): OnopsNode => ({
  id,
  name: id.toUpperCase(),
  kind: "router",
  node_type: "qemu",
  x: 0,
  y: 0,
  netops: { vendor: "vyos", mgmt_ip: "" },
});
const link = (id: string, s: string, si: string, t: string, ti: string): OnopsLink => ({
  id,
  source: s,
  target: t,
  source_interface: si,
  target_interface: ti,
});
const iface = (name: string, addr: string, extra: Partial<IfaceFact> = {}): IfaceFact => ({
  name,
  addrs: addr ? [addr] : [],
  adminUp: true,
  operUp: true,
  mtu: 1500,
  ...extra,
});
const oif = (name: string, area: string, extra: Partial<OspfIfaceFact> = {}): OspfIfaceFact => ({
  name,
  area,
  ip: null,
  cost: 10,
  state: "DR",
  passive: false,
  mtu: 1500,
  networkType: "BROADCAST",
  ...extra,
});
const nbr = (routerId: string, state: string, iface: string, address: string): OspfNeighborFact => ({
  routerId,
  state,
  iface,
  address,
});
function ok(id: string, facts: Partial<DeviceFacts>): DeviceResult {
  return {
    status: "ok",
    nodeId: id,
    name: id.toUpperCase(),
    vendor: "vyos",
    facts: { interfaces: [], ospf: null, raw: [], notes: [], ...facts },
  };
}
const ospf = (rid: string, interfaces: OspfIfaceFact[], neighbors: OspfNeighborFact[]) => ({
  routerId: rid,
  isAsbr: false,
  areaTypes: {},
  interfaces,
  neighbors,
});

/** r1 eth0 — eth0 r2, both area 0, healthy unless overridden. */
function pair(over: { r1?: Partial<DeviceFacts>; r2?: Partial<DeviceFacts> } = {}) {
  const nodes = [node("r1"), node("r2")];
  const links = [link("l1", "r1", "eth0", "r2", "eth0")];
  const devices = {
    r1: ok("r1", {
      interfaces: [iface("eth0", "10.0.12.1/30")],
      ospf: ospf("1.1.1.1", [oif("eth0", "0.0.0.0")], [nbr("2.2.2.2", "Full", "eth0", "10.0.12.2")]),
      ...over.r1,
    }),
    r2: ok("r2", {
      interfaces: [iface("eth0", "10.0.12.2/30")],
      ospf: ospf("2.2.2.2", [oif("eth0", "0.0.0.0")], [nbr("1.1.1.1", "Full", "eth0", "10.0.12.1")]),
      ...over.r2,
    }),
  };
  return runChecks({ nodes, links, devices });
}

describe("sameSubnet", () => {
  it("compares both ways", () => {
    expect(sameSubnet("10.0.0.1/30", "10.0.0.2/30")).toBe(true);
    expect(sameSubnet("10.0.0.1/30", "10.0.0.5/30")).toBe(false);
    expect(sameSubnet("10.0.0.1/24", "10.0.0.200/30")).toBe(false);
  });
});

describe("runChecks", () => {
  it("passes a healthy link", () => {
    const r = pair();
    expect(r.findings).toEqual([]);
    expect(r.linkHealth.l1).toBe("ok");
    expect(r.nodeHealth).toEqual({ r1: "ok", r2: "ok" });
  });

  it("flags an OSPF area mismatch", () => {
    const r = pair({
      r2: {
        interfaces: [iface("eth0", "10.0.12.2/30")],
        ospf: ospf("2.2.2.2", [oif("eth0", "0.0.0.2")], []),
      },
      r1: {
        interfaces: [iface("eth0", "10.0.12.1/30")],
        ospf: ospf("1.1.1.1", [oif("eth0", "0.0.0.0")], []),
      },
    });
    expect(r.findings.map((f) => f.id)).toContain("area:l1");
    const f = r.findings.find((x) => x.id === "area:l1")!;
    expect(f.severity).toBe("err");
    expect(f.chip).toBe("area 0 ≠ 2");
    expect(r.linkHealth.l1).toBe("err");
    expect(r.ospf?.linkAreas.l1).toEqual({ source: "0.0.0.0", target: "0.0.0.2" });
  });

  it("explains ExStart with an MTU mismatch", () => {
    const r = pair({
      r1: {
        interfaces: [iface("eth0", "10.0.12.1/30", { mtu: 1400 })],
        ospf: ospf("1.1.1.1", [oif("eth0", "0.0.0.0")], [nbr("2.2.2.2", "ExStart", "eth0", "10.0.12.2")]),
      },
    });
    const f = r.findings.find((x) => x.id === "ospfmtu:l1")!;
    expect(f.title).toContain("ExStart");
    expect(f.severity).toBe("err");
  });

  it("accepts 2-Way only between two DROthers", () => {
    const twoWay = (state: string) =>
      pair({
        r1: {
          interfaces: [iface("eth0", "10.0.12.1/30")],
          ospf: ospf("1.1.1.1", [oif("eth0", "0.0.0.0", { state })], [nbr("2.2.2.2", "2-Way", "eth0", "10.0.12.2")]),
        },
        r2: {
          interfaces: [iface("eth0", "10.0.12.2/30")],
          ospf: ospf("2.2.2.2", [oif("eth0", "0.0.0.0", { state })], [nbr("1.1.1.1", "2-Way", "eth0", "10.0.12.1")]),
        },
      });
    expect(twoWay("DROther").findings).toEqual([]);
    const waiting = twoWay("Waiting").findings;
    expect(waiting.map((f) => f.id)).toEqual(["ospfstuck:l1"]);
    expect(waiting[0].detail).toContain("Waiting");
  });

  it("reports the least advanced side of a stuck adjacency", () => {
    const r = pair({
      r1: {
        interfaces: [iface("eth0", "10.0.12.1/30")],
        ospf: ospf("1.1.1.1", [oif("eth0", "0.0.0.0", { state: "Waiting" })], [nbr("2.2.2.2", "2-Way", "eth0", "10.0.12.2")]),
      },
      r2: {
        interfaces: [iface("eth0", "10.0.12.2/30")],
        ospf: ospf("2.2.2.2", [oif("eth0", "0.0.0.0", { state: "DR" })], [nbr("1.1.1.1", "ExStart", "eth0", "10.0.12.1")]),
      },
    });
    expect(r.findings[0].title).toContain("2-Way");
  });

  it("flags a missing adjacency", () => {
    const r = pair({
      r1: { interfaces: [iface("eth0", "10.0.12.1/30")], ospf: ospf("1.1.1.1", [oif("eth0", "0.0.0.0")], []) },
      r2: { interfaces: [iface("eth0", "10.0.12.2/30")], ospf: ospf("2.2.2.2", [oif("eth0", "0.0.0.0")], []) },
    });
    expect(r.findings.map((f) => f.id)).toEqual(["noadj:l1"]);
  });

  it("flags subnet mismatch and admin-down", () => {
    expect(
      pair({ r2: { interfaces: [iface("eth0", "10.0.99.2/30")], ospf: null } }).findings.map((f) => f.id),
    ).toContain("subnet:l1");
    const down = pair({ r2: { interfaces: [iface("eth0", "10.0.12.2/30", { adminUp: false, operUp: false })] } });
    expect(down.findings.map((f) => f.id)).toEqual(["admindown:l1"]);
    expect(down.findings[0].severity).toBe("warn");
  });

  it("flags OSPF on one end only", () => {
    const r = pair({ r2: { interfaces: [iface("eth0", "10.0.12.2/30")], ospf: null } });
    expect(r.findings.map((f) => f.id)).toEqual(["ospfonesided:l1"]);
  });

  it("flags duplicate router ids and areas cut off from the backbone", () => {
    const nodes = [node("r1"), node("r2"), node("r3")];
    const links = [link("l1", "r1", "eth0", "r2", "eth0")];
    const devices = {
      r1: ok("r1", { interfaces: [iface("eth0", "10.0.12.1/30")], ospf: ospf("9.9.9.9", [oif("eth0", "0.0.0.0")], [nbr("9.9.9.9", "Full", "eth0", "10.0.12.2")]) }),
      r2: ok("r2", { interfaces: [iface("eth0", "10.0.12.2/30")], ospf: ospf("9.9.9.9", [oif("eth0", "0.0.0.0")], [nbr("9.9.9.9", "Full", "eth0", "10.0.12.1")]) }),
      r3: ok("r3", { interfaces: [], ospf: ospf("3.3.3.3", [oif("lo", "0.0.0.5", { passive: true })], []) }),
    };
    const r = runChecks({ nodes, links, devices });
    expect(r.findings.map((f) => f.id).sort()).toEqual(["detached:0.0.0.5", "duprid:9.9.9.9"]);
    expect(r.ospf?.nodeExtras.r3).toEqual([{ iface: "lo", area: "0.0.0.5", ip: null, passive: true }]);
  });

  it("reports unreachable and skipped devices without colouring links", () => {
    const nodes = [node("r1"), node("r2")];
    const links = [link("l1", "r1", "eth0", "r2", "eth0")];
    const r = runChecks({
      nodes,
      links,
      devices: {
        r1: { status: "failed", nodeId: "r1", name: "R1", vendor: "vyos", error: "timed out", raw: [] },
        r2: { status: "skipped", nodeId: "r2", name: "R2", vendor: "vyos", reason: "Stopped in GNS3" },
      },
    });
    expect(r.findings.map((f) => f.severity)).toEqual(["err", "info"]);
    expect(r.nodeHealth).toEqual({ r1: "err", r2: "unknown" });
    expect(r.linkHealth.l1).toBe("unknown");
  });
});

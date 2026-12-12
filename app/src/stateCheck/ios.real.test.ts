// The Cisco IOS parsers against output captured from the lab's real 7200
// (IOS 15.2(4)S6). The captures live in backend/tests/fixtures, where the
// Simulator is checked against them too (test_sim_ios*.py), so both agree
// with the real thing.
import { describe, expect, it } from "vitest";
import base from "../../../backend/tests/fixtures/ios-real.json";
import ospfLab from "../../../backend/tests/fixtures/ios-ospf-real.json";
import { ifaceKey } from "./areas";
import { runChecks, type CheckInput } from "./checks";
import {
  IOS_COMMANDS,
  parseIos,
  parseIosInterfaces,
  parseIosInterfacesBrief,
  parseIosIpInterfaces,
  parseIosOspf,
  parseIosOspfInterfaces,
  parseIosOspfNeighbors,
} from "./ios";
import type { DeviceResult } from "./types";

type OnopsNode = CheckInput["nodes"][number];
type OnopsLink = CheckInput["links"][number];

type Outputs = Record<string, string>;
const R1 = base.base.R1 as Outputs;
const ospfOut = (router: string, command: string) => (ospfLab.base as Record<string, Outputs>)[router][command];
const scenario = (name: string, router: string, command: string) =>
  (ospfLab.scenarios.find((s) => s.name === name)!.show as unknown as Record<string, Outputs>)[router][command];
const byName = <T extends { name: string }>(xs: T[] | null | "not-running") =>
  Object.fromEntries((Array.isArray(xs) ? xs : []).map((x) => [x.name, x]));

describe("real IOS interfaces", () => {
  it("parses `show interfaces`", () => {
    const got = byName(parseIosInterfaces(R1["show interfaces"]));
    expect(got["FastEthernet0/0"]).toEqual({
      name: "FastEthernet0/0",
      addrs: ["10.0.12.1/30"],
      adminUp: true,
      operUp: true,
      mtu: 1500,
      description: "to R2",
    });
    expect(got["FastEthernet1/1"]).toMatchObject({
      addrs: [],
      adminUp: false,
      operUp: false,
    });
    expect(got.Loopback0).toMatchObject({
      addrs: ["1.1.1.1/32"],
      operUp: true,
    });
    expect(Object.keys(got)).toHaveLength(7);
  });

  it("parses `show ip interface brief`, which has states but no masks", () => {
    const got = byName(parseIosInterfacesBrief(R1["show ip interface brief"]));
    expect(Object.keys(got)).toEqual(Object.keys(byName(parseIosInterfaces(R1["show interfaces"]))));
    expect(got["FastEthernet0/0"]).toMatchObject({
      addrs: [],
      adminUp: true,
      operUp: true,
    });
    expect(got["GigabitEthernet3/0"]).toMatchObject({
      adminUp: false,
      operUp: false,
    });
  });

  it("parses `show ip interface`", () => {
    const got = parseIosIpInterfaces(base.cdp_R2_after_management["show ip interface"]);
    expect(got?.get("FastEthernet0/0")).toEqual({
      addrs: ["10.0.12.2/30"],
      mtu: 1500,
    });
  });

  it("takes addresses and the IP MTU from `show ip interface`", () => {
    const ipIface = [
      "FastEthernet0/0 is up, line protocol is up",
      "  Internet address is 10.0.12.1/30",
      "  Secondary address 192.0.2.1/24",
      "  MTU is 1400 bytes",
      "FastEthernet1/1 is administratively down, line protocol is down",
      "  Internet protocol processing disabled",
    ].join("\n");
    const facts = parseIos([
      { command: IOS_COMMANDS.ifaces, output: R1["show interfaces"] },
      { command: IOS_COMMANDS.ipIfaces, output: ipIface },
    ]);
    const got = byName(facts.interfaces);
    expect(got["FastEthernet0/0"]).toMatchObject({
      addrs: ["10.0.12.1/30", "192.0.2.1/24"],
      mtu: 1400,
    });
    // Not in `show ip interface`: its address stays, its IP MTU is unknown.
    expect(got["FastEthernet1/0"]).toMatchObject({
      addrs: ["10.0.15.1/24"],
      mtu: null,
    });
  });

  it("leaves the MTU unknown when `show ip interface` can't be read", () => {
    const facts = parseIos([
      { command: IOS_COMMANDS.ifaces, output: R1["show interfaces"] },
      { command: IOS_COMMANDS.ipIfaces, output: "% Invalid input detected at '^' marker." },
    ]);
    expect(byName(facts.interfaces)["FastEthernet0/0"]).toMatchObject({ addrs: ["10.0.12.1/30"], mtu: null });
    expect(facts.notes).toEqual(["Couldn't read the IP settings of the interfaces (addresses and IP MTU)."]);
  });

  it("falls back to the brief list when `show interfaces` can't be read", () => {
    const facts = parseIos([
      {
        command: IOS_COMMANDS.ifaces,
        output: "% Invalid input detected at '^' marker.",
      },
      {
        command: IOS_COMMANDS.ifacesBrief,
        output: R1["show ip interface brief"],
      },
      {
        command: IOS_COMMANDS.ipIfaces,
        output: base.cdp_R2_after_management["show ip interface"],
      },
    ]);
    expect(byName(facts.interfaces)["FastEthernet0/0"]).toMatchObject({
      addrs: ["10.0.12.2/30"],
      mtu: 1500,
    });
  });
});

describe("real IOS OSPF", () => {
  it("reads the routers' roles and areas", () => {
    expect(parseIosOspf(ospfOut("R1", "show ip ospf"))).toEqual({
      routerId: "1.1.1.1",
      isAsbr: true,
      areaTypes: { "0.0.0.0": "normal" },
    });
    expect(parseIosOspf(ospfOut("R2", "show ip ospf"))).toEqual({
      routerId: "2.2.2.2",
      isAsbr: false,
      areaTypes: { "0.0.0.0": "normal", "0.0.0.1": "normal" },
    });
  });

  it("reads stub, totally stubby and NSSA areas", () => {
    for (const [name, type, asbr] of [
      ["stub", "stub", false],
      ["totally_stubby", "stub", false],
      ["nssa", "nssa", true],
    ] as const) {
      const got = parseIosOspf(scenario(name, "R4", "show ip ospf"));
      expect(got).toMatchObject({
        isAsbr: asbr,
        areaTypes: { "0.0.0.0": "normal", "0.0.0.2": type },
      });
    }
  });

  it("reads OSPF interfaces in FRR's words", () => {
    const got = byName(parseIosOspfInterfaces(ospfOut("R2", "show ip ospf interface")));
    expect(got.Loopback0).toMatchObject({
      area: "0.0.0.0",
      state: "Loopback",
      networkType: "LOOPBACK",
    });
    expect(got["FastEthernet2/0"]).toMatchObject({
      state: "DROther",
      networkType: "BROADCAST",
      cost: 1,
    });
    expect(got["FastEthernet0/0"]).toMatchObject({
      state: "Point-To-Point",
      networkType: "POINTOPOINT",
    });
    expect(got["FastEthernet1/0"]).toEqual({
      name: "FastEthernet1/0",
      area: "0.0.0.1",
      ip: "10.0.23.1/30",
      cost: 50,
      state: "Backup",
      passive: false,
      mtu: null,
      networkType: "BROADCAST",
    });
  });

  it("reads neighbors, point-to-point ones too", () => {
    const got = parseIosOspfNeighbors(ospfOut("R2", "show ip ospf neighbor"));
    expect(got).toEqual([
      {
        routerId: "1.1.1.1",
        state: "2-Way",
        address: "10.0.0.1",
        iface: "FastEthernet2/0",
      },
      {
        routerId: "3.3.3.3",
        state: "Full",
        address: "10.0.0.3",
        iface: "FastEthernet2/0",
      },
      {
        routerId: "4.4.4.4",
        state: "Full",
        address: "10.0.0.4",
        iface: "FastEthernet2/0",
      },
      {
        routerId: "1.1.1.1",
        state: "Full",
        address: "10.0.12.1",
        iface: "FastEthernet0/0",
      },
      {
        routerId: "3.3.3.3",
        state: "Full",
        address: "10.0.23.2",
        iface: "FastEthernet1/0",
      },
    ]);
    const stuck = parseIosOspfNeighbors(scenario("mtu_mismatch", "R2", "show ip ospf neighbor"));
    expect(Array.isArray(stuck) && stuck.find((n) => n.iface === "FastEthernet1/0")).toMatchObject({
      routerId: "3.3.3.3",
      state: "ExStart",
    });
  });

  it("parses every router's OSPF output", () => {
    for (const r of ["R1", "R2", "R3", "R4"]) {
      const facts = parseIos(
        (["ospf", "ospfIf", "ospfNbr"] as const).map((k) => ({
          command: IOS_COMMANDS[k],
          output: ospfOut(r, IOS_COMMANDS[k]),
        })),
      );
      expect(facts.ospf?.routerId).toBe(`${r[1]}.${r[1]}.${r[1]}.${r[1]}`);
      expect(facts.ospf?.interfaces.length).toBeGreaterThan(1);
      expect(facts.ospf?.neighbors.length).toBeGreaterThan(0);
      expect(facts.notes).toEqual(["Couldn't read the interface list."]);
    }
  });

  it("reads a router without OSPF (IOS prints nothing) as not running it", () => {
    const facts = parseIos([
      { command: IOS_COMMANDS.ifaces, output: R1["show interfaces"] },
      {
        command: IOS_COMMANDS.ipIfaces,
        output: base.cdp_R2_after_management["show ip interface"],
      },
      ...(["ospf", "ospfIf", "ospfNbr"] as const).map((k) => ({
        command: IOS_COMMANDS[k],
        output: "",
      })),
    ]);
    expect(facts.ospf).toBeNull();
    expect(facts.notes).toEqual([]);
  });

  it("notes OSPF output it can't read", () => {
    const facts = parseIos(
      (["ospf", "ospfIf", "ospfNbr"] as const).map((k) => ({
        command: IOS_COMMANDS[k],
        output: "% Invalid input",
      })),
    );
    expect(facts.notes).toContain("Couldn't read any OSPF state.");
  });
});

describe("checks across a Cisco link", () => {
  const node = (id: string): OnopsNode => ({
    id,
    name: id,
    kind: "router",
    node_type: "dynamips",
    x: 0,
    y: 0,
    netops: { vendor: "cisco_ios", mgmt_ip: "" },
  });
  // One port each: the brief list names it, `show ip interface` gives its
  // address and IP MTU, and the OSPF output is the lab's.
  const device = (
    id: string,
    port: string,
    addr: string,
    mtu: number,
    ospf: (k: "ospf" | "ospfIf" | "ospfNbr") => string,
  ): DeviceResult => ({
    status: "ok",
    nodeId: id,
    name: id,
    vendor: "cisco_ios",
    facts: parseIos([
      {
        command: IOS_COMMANDS.ifacesBrief,
        output: `Interface              IP-Address      OK? Method Status                Protocol\n${port}        ${addr.split("/")[0]}       YES manual up                    up\n`,
      },
      {
        command: IOS_COMMANDS.ipIfaces,
        output: `${port} is up, line protocol is up\n  Internet address is ${addr}\n  MTU is ${mtu} bytes\n`,
      },
      ...(["ospf", "ospfIf", "ospfNbr"] as const).map((k) => ({
        command: IOS_COMMANDS[k],
        output: ospf(k),
      })),
    ]),
  });

  it("finds the `ip mtu` mismatch that leaves R2 in EXSTART, with the canvas's short port names", () => {
    const r2 = device("R2", "FastEthernet1/0", "10.0.23.1/30", 1400, (k) =>
      k === "ospfNbr"
        ? scenario("mtu_mismatch", "R2", IOS_COMMANDS.ospfNbr)
        : k === "ospfIf"
          ? scenario("mtu_mismatch", "R2", "show ip ospf interface FastEthernet1/0")
          : ospfOut("R2", IOS_COMMANDS.ospf),
    );
    const r3 = device("R3", "FastEthernet0/0", "10.0.23.2/30", 1500, (k) => ospfOut("R3", IOS_COMMANDS[k]));
    const link: OnopsLink = {
      id: "l1",
      source: "R2",
      target: "R3",
      source_interface: "Fa1/0",
      target_interface: "Fa0/0",
    };
    const got = runChecks({
      nodes: [node("R2"), node("R3")],
      links: [link],
      devices: { R2: r2, R3: r3 },
    });
    expect(got.findings.map((f) => [f.id, f.severity, f.title])).toContainEqual([
      "ospfmtu:l1",
      "err",
      "OSPF stuck in ExStart on R2 Fa1/0 ↔ R3 Fa0/0: MTU mismatch",
    ]);
    expect(got.ospf?.linkAreas.l1).toEqual({
      source: "0.0.0.1",
      target: "0.0.0.1",
    });
  });
});

describe("interface names", () => {
  it("matches Cisco's abbreviations and spacing", () => {
    expect(ifaceKey("Fa0/0")).toBe(ifaceKey("FastEthernet0/0"));
    expect(ifaceKey("Gi 3/0")).toBe(ifaceKey("GigabitEthernet3/0"));
    expect(ifaceKey("Lo0")).toBe(ifaceKey("Loopback0"));
    expect(ifaceKey("Et1/0")).toBe(ifaceKey("Ethernet1/0"));
    expect(ifaceKey("eth0")).toBe("eth0");
    expect(ifaceKey("ge-0/0/0")).toBe("ge-0/0/0");
  });
});

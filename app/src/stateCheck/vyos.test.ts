import { describe, expect, it } from "vitest";
import {
  areaLabel,
  normalizeArea,
  parseIpJson,
  parseOspfIfacesJson,
  parseOspfIfacesText,
  parseOspfJson,
  parseOspfNeighborsJson,
  parseOspfNeighborsText,
  parseOspfText,
  parseVyos,
  parseVyosInterfaces,
  redactSecrets,
  VYOS_COMMANDS,
} from "./vyos";

const IP_JSON = JSON.stringify([
  { ifindex: 1, ifname: "lo", flags: ["LOOPBACK", "UP", "LOWER_UP"], mtu: 65536, operstate: "UNKNOWN",
    addr_info: [{ family: "inet", local: "127.0.0.1", prefixlen: 8 }, { family: "inet", local: "10.255.0.1", prefixlen: 32 }] },
  { ifindex: 2, ifname: "eth0", flags: ["BROADCAST", "MULTICAST", "UP", "LOWER_UP"], mtu: 1500, operstate: "UP",
    addr_info: [{ family: "inet", local: "10.0.12.1", prefixlen: 30 }, { family: "inet6", local: "fe80::1", prefixlen: 64 }] },
  { ifindex: 3, ifname: "eth1", flags: ["BROADCAST", "MULTICAST"], mtu: 1500, operstate: "DOWN", addr_info: [] },
  { ifindex: 4, ifname: "eth0.10@eth0", flags: ["UP", "LOWER_UP"], mtu: 1500, operstate: "UP", addr_info: [] },
]);

const SHOW_INTERFACES = `Codes: S - State, L - Link, u - Up, D - Down, A - Admin Down
Interface        IP Address                        S/L  Description
---------        ----------                        ---  -----------
eth0             10.0.12.1/30                      u/u  to-R2
eth1             -                                 A/D
eth2             10.0.13.1/30                      u/D
lo               127.0.0.1/8                       u/u
                 10.255.0.1/32
                 ::1/128
`;

const OSPF_JSON = JSON.stringify({
  routerId: "1.1.1.1",
  asbrRouter: "injectingExternalRoutingInformation",
  areas: { "0.0.0.0": { backbone: true }, "0.0.0.1": { nssa: true } },
});

const OSPF_TEXT = ` OSPF Routing Process, Router ID: 1.1.1.1
 This router is an ABR, ABR type is: Alternative Cisco
 This router is an ASBR (injecting external routing information)
 Area ID: 0.0.0.0 (Backbone)
 Area ID: 0.0.0.2 (Stub)
`;

const OSPF_IF_JSON = JSON.stringify({
  interfaces: {
    eth0: { ifUp: true, mtuBytes: 1500, ospfEnabled: true, ipAddress: "10.0.12.1", ipAddressPrefixlen: 30,
      area: "0.0.0.0", networkType: "BROADCAST", cost: 10, state: "DR", nbrCount: 1, nbrAdjacentCount: 1 },
    lo: { ifUp: true, mtuBytes: 65536, ospfEnabled: true, ipAddress: "10.255.0.1", ipAddressPrefixlen: 32,
      area: "0.0.0.1 [NSSA]", networkType: "LOOPBACK", cost: 10, state: "Loopback", timerPassiveIface: true },
    eth3: { ifUp: true, ospfEnabled: false },
  },
});

const OSPF_IF_TEXT = `eth0 is up
  ifindex 2, MTU 1400 bytes, BW 1000 Mbit <UP,BROADCAST,RUNNING,MULTICAST>
  Internet Address 10.0.12.1/30, Broadcast 10.0.12.3, Area 0.0.0.0
  MTU mismatch detection: enabled
  Router ID 1.1.1.1, Network Type BROADCAST, Cost: 10
  Transmit Delay is 1 sec, State DR, Priority 1
  Neighbor Count is 1, Adjacent neighbor count is 1
eth1 is up
  ifindex 3, MTU 1500 bytes, BW 1000 Mbit <UP,BROADCAST,RUNNING,MULTICAST>
  OSPF not enabled on this interface
lo is up
  ifindex 1, MTU 65536 bytes, BW 0 Mbit <UP,LOOPBACK,RUNNING>
  Internet Address 10.255.0.1/32, Area 0.0.0.1
  Router ID 1.1.1.1, Network Type LOOPBACK, Cost: 10
  Transmit Delay is 1 sec, State Loopback, Priority 1
  No Hellos (Passive interface)
`;

const NBR_JSON = JSON.stringify({
  neighbors: {
    "2.2.2.2": [{ nbrPriority: 1, nbrState: "Full/DR", address: "10.0.12.2", ifaceName: "eth0:10.0.12.1" }],
    "3.3.3.3": [{ nbrPriority: 1, nbrState: "ExStart/DROther", address: "10.0.13.2", ifaceName: "eth2:10.0.13.1" }],
  },
});

const NBR_TEXT = `
Neighbor ID     Pri State           Up Time         Dead Time Address         Interface                        RXmtL RqstL DBsmL
2.2.2.2           1 Full/DR         1h02m03s          38.123s 10.0.12.2       eth0:10.0.12.1                       0     0     0
3.3.3.3           1 ExStart/DROther    2m01s          31.000s 10.0.13.2       eth2:10.0.13.1                       0     0     0
`;

describe("areas", () => {
  it("normalizes area ids", () => {
    expect(normalizeArea("1")).toBe("0.0.0.1");
    expect(normalizeArea("0.0.0.2 [Stub]")).toBe("0.0.0.2");
    expect(normalizeArea(0)).toBe("0.0.0.0");
    expect(normalizeArea(256)).toBe("0.0.1.0");
  });
  it("labels areas compactly", () => {
    expect(areaLabel("0.0.0.0")).toBe("0");
    expect(areaLabel("0.0.0.12")).toBe("12");
    expect(areaLabel("10.0.0.1")).toBe("10.0.0.1");
  });
});

describe("interfaces", () => {
  it("parses ip -j addr", () => {
    const r = parseIpJson(IP_JSON)!;
    expect(r.map((i) => i.name)).toEqual(["lo", "eth0", "eth1", "eth0.10"]);
    expect(r[0]).toMatchObject({ addrs: ["127.0.0.1/8", "10.255.0.1/32"], adminUp: true, operUp: true });
    expect(r[1]).toMatchObject({ addrs: ["10.0.12.1/30"], adminUp: true, operUp: true, mtu: 1500 });
    expect(r[2]).toMatchObject({ adminUp: false, operUp: false });
  });
  it("rejects non-JSON", () => {
    expect(parseIpJson("Invalid command: [ip]")).toBeNull();
  });
  it("parses VyOS show interfaces", () => {
    const r = parseVyosInterfaces(SHOW_INTERFACES)!;
    expect(r.map((i) => i.name)).toEqual(["eth0", "eth1", "eth2", "lo"]);
    expect(r[0]).toMatchObject({ addrs: ["10.0.12.1/30"], adminUp: true, operUp: true, description: "to-R2" });
    expect(r[1]).toMatchObject({ addrs: [], adminUp: false, operUp: false });
    expect(r[2]).toMatchObject({ adminUp: true, operUp: false });
    expect(r[3].addrs).toEqual(["127.0.0.1/8", "10.255.0.1/32"]);
  });
});

describe("ospf process", () => {
  it("parses JSON", () => {
    expect(parseOspfJson(OSPF_JSON)).toEqual({
      routerId: "1.1.1.1",
      isAsbr: true,
      areaTypes: { "0.0.0.0": "normal", "0.0.0.1": "nssa" },
    });
  });
  it("treats an empty object or an error as not running", () => {
    expect(parseOspfJson("{}")).toBe("not-running");
    expect(parseOspfJson("% OSPF instance not found")).toBe("not-running");
    expect(parseOspfText("% OSPF instance not found")).toBe("not-running");
  });
  it("parses text", () => {
    expect(parseOspfText(OSPF_TEXT)).toEqual({
      routerId: "1.1.1.1",
      isAsbr: true,
      areaTypes: { "0.0.0.0": "normal", "0.0.0.2": "stub" },
    });
  });
});

describe("ospf interfaces", () => {
  it("parses JSON (FRR 8+ layout), skipping disabled ones", () => {
    const r = parseOspfIfacesJson(OSPF_IF_JSON) as any[];
    expect(r.map((i) => i.name)).toEqual(["eth0", "lo"]);
    expect(r[0]).toMatchObject({ area: "0.0.0.0", ip: "10.0.12.1/30", cost: 10, state: "DR", mtu: 1500, passive: false });
    expect(r[1]).toMatchObject({ area: "0.0.0.1", passive: true });
  });
  it("parses the older top-level layout", () => {
    const r = parseOspfIfacesJson(JSON.stringify({ eth0: { area: "0.0.0.3", ipAddress: "10.0.0.1" } })) as any[];
    expect(r[0]).toMatchObject({ name: "eth0", area: "0.0.0.3", ip: "10.0.0.1" });
  });
  it("parses text", () => {
    const r = parseOspfIfacesText(OSPF_IF_TEXT) as any[];
    expect(r.map((i) => i.name)).toEqual(["eth0", "lo"]);
    expect(r[0]).toMatchObject({ area: "0.0.0.0", ip: "10.0.12.1/30", cost: 10, state: "DR", mtu: 1400, networkType: "BROADCAST" });
    expect(r[1]).toMatchObject({ area: "0.0.0.1", passive: true, state: "Loopback" });
  });
});

describe("ospf neighbors", () => {
  it("parses JSON", () => {
    expect(parseOspfNeighborsJson(NBR_JSON)).toEqual([
      { routerId: "2.2.2.2", state: "Full", address: "10.0.12.2", iface: "eth0" },
      { routerId: "3.3.3.3", state: "ExStart", address: "10.0.13.2", iface: "eth2" },
    ]);
  });
  it("parses text", () => {
    expect(parseOspfNeighborsText(NBR_TEXT)).toEqual([
      { routerId: "2.2.2.2", state: "Full", address: "10.0.12.2", iface: "eth0" },
      { routerId: "3.3.3.3", state: "ExStart", address: "10.0.13.2", iface: "eth2" },
    ]);
  });
});

describe("parseVyos", () => {
  it("prefers JSON and fills MTU from OSPF when the text list lacks it", () => {
    const facts = parseVyos([
      { command: VYOS_COMMANDS.ifacesJson, output: "Invalid command" },
      { command: VYOS_COMMANDS.ifacesText, output: SHOW_INTERFACES },
      { command: VYOS_COMMANDS.ospfJson, output: OSPF_JSON },
      { command: VYOS_COMMANDS.ospfIfJson, output: OSPF_IF_JSON },
      { command: VYOS_COMMANDS.ospfNbrJson, output: "vtysh: permission denied" },
      { command: VYOS_COMMANDS.ospfNbrText, output: NBR_TEXT },
    ]);
    expect(facts.notes).toEqual([]);
    expect(facts.interfaces.find((i) => i.name === "eth0")?.mtu).toBe(1500);
    expect(facts.ospf?.routerId).toBe("1.1.1.1");
    expect(facts.ospf?.neighbors).toHaveLength(2);
  });
  it("reports no OSPF when nothing runs", () => {
    const facts = parseVyos([
      { command: VYOS_COMMANDS.ifacesJson, output: IP_JSON },
      { command: VYOS_COMMANDS.ospfJson, output: "{}" },
      { command: VYOS_COMMANDS.ospfIfJson, output: "{}" },
      { command: VYOS_COMMANDS.ospfNbrJson, output: "{}" },
    ]);
    expect(facts.ospf).toBeNull();
    expect(facts.notes).toEqual([]);
  });
});

// Shapes seen on a real VyOS 1.4 lab (FRR 9/10).
describe("VyOS 1.4 output", () => {
  it("parses show interfaces with MAC/VRF/MTU columns", () => {
    const out = `Codes: S - State, L - Link, u - Up, D - Down, A - Admin Down
Interface    IP Address         MAC                VRF        MTU  S/L    Description
-----------  -----------------  -----------------  -------  -----  -----  -------------
eth0         172.16.1.2/30      0c:e9:7b:6c:00:00  default   1500  u/u
eth2         -                  0c:e9:7b:6c:00:02  default   1500  u/D    spare port
lo           127.0.0.1/8        00:00:00:00:00:00  default  65536  u/u
             ::1/128
`;
    const r = parseVyosInterfaces(out)!;
    expect(r.map((i) => [i.name, i.addrs.join(","), i.operUp, i.mtu])).toEqual([
      ["eth0", "172.16.1.2/30", true, 1500],
      ["eth2", "", false, 1500],
      ["lo", "127.0.0.1/8", true, 65536],
    ]);
    expect(r[1].description).toBe("spare port");
  });
  it("reads the neighbor address from ifaceAddress", () => {
    const out = JSON.stringify({
      neighbors: {
        "10.255.0.1": [{ nbrState: "2-Way/DROther", ifaceAddress: "172.16.1.1", ifaceName: "eth0:172.16.1.2" }],
        "10.255.0.3": [{ nbrState: "Full/DROther", ifaceAddress: "172.16.20.1", ifaceName: "VLINK0" }],
      },
    });
    expect(parseOspfNeighborsJson(out)).toEqual([
      { routerId: "10.255.0.1", state: "2-Way", address: "172.16.1.1", iface: "eth0" },
      { routerId: "10.255.0.3", state: "Full", address: "172.16.20.1", iface: "VLINK0" },
    ]);
  });
  it("detects the 'not enabled in vrf' message", () => {
    expect(parseOspfIfacesText("% OSPF is not enabled in vrf default")).toBe("not-running");
  });
  it("masks keys in config output", () => {
    const cfg = `set protocols ospf area 10 virtual-link 10.255.0.3 authentication md5 key-id 1 md5-key 'LabArea0Key'
set protocols ospf interface eth0 authentication md5 key-id 1 md5-key 'LabArea0Key'
set protocols ospf area 0 network '172.16.1.0/30'`;
    const r = redactSecrets(cfg);
    expect(r).not.toContain("LabArea0Key");
    expect(r).toContain("key-id 1 md5-key '****'");
    expect(r).toContain("network '172.16.1.0/30'");
  });
});

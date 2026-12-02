// The VyOS parsers against output captured from real VyOS (see
// fixtures/vyos-real/README.md). The Simulator is checked against the same
// files by backend/tests/test_sim.py, so both agree with the real thing.
import { describe, expect, it } from "vitest";
import ipJson from "./fixtures/vyos-real/base/R3__ip_-j_addr_show.txt?raw";
import ospfNeighbor from "./fixtures/vyos-real/base/R3__show_ip_ospf_neighbor.txt?raw";
import showInterfaces from "./fixtures/vyos-real/base/R3__show_interfaces.txt?raw";
import showEthernet from "./fixtures/vyos-real/edge/R2__show_interfaces_ethernet.txt?raw";
import { parseIpJson, parseOspfNeighborsText, parseVyos, parseVyosInterfaces, VYOS_COMMANDS } from "./vyos";

// R3: eth0 addressed and linked, eth1/eth3 unlinked, eth2 disabled.
const R3 = [
  { name: "eth0", addrs: ["10.0.23.2/30"], adminUp: true, operUp: true, mtu: 1500 },
  { name: "eth1", addrs: [], adminUp: true, operUp: false, mtu: 1500 },
  { name: "eth2", addrs: [], adminUp: false, operUp: false, mtu: 1500 },
  { name: "eth3", addrs: [], adminUp: true, operUp: false, mtu: 1500 },
  { name: "lo", addrs: ["127.0.0.1/8", "3.3.3.3/32"], adminUp: true, operUp: true, mtu: 65536 },
];

const byName = <T extends { name: string }>(xs: T[] | null) => Object.fromEntries((xs ?? []).map((x) => [x.name, x]));

describe("real VyOS output", () => {
  it("parses `ip -j addr show`", () => {
    const got = byName(parseIpJson(ipJson));
    for (const want of R3) expect(got[want.name]).toMatchObject(want);
  });

  it("parses `show interfaces`", () => {
    const got = byName(parseVyosInterfaces(showInterfaces));
    for (const want of R3) expect(got[want.name]).toMatchObject(want);
  });

  it("parses the older layout `show interfaces ethernet` still prints", () => {
    expect(parseVyosInterfaces(showEthernet)?.map((i) => [i.name, i.operUp])).toEqual([
      ["eth0", true],
      ["eth1", true],
      ["eth2", false],
      ["eth3", false],
    ]);
  });

  it("reads a router without OSPF as not running it", () => {
    expect(parseOspfNeighborsText(ospfNeighbor)).toBe("not-running");
    const facts = parseVyos([
      { command: VYOS_COMMANDS.ifacesJson, output: ipJson },
      ...[VYOS_COMMANDS.ospfJson, VYOS_COMMANDS.ospfText, VYOS_COMMANDS.ospfIfJson, VYOS_COMMANDS.ospfNbrJson].map(
        (command) => ({ command, output: ospfNeighbor }),
      ),
    ]);
    expect(facts.ospf).toBeNull();
    expect(facts.notes).toEqual([]);
  });
});

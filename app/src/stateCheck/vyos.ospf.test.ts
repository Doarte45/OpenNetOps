// The OSPF parsers against real VyOS (FRR 10) output: four routers in two
// areas, with an MTU mismatch (R1 eth1 / R4 eth0), an area mismatch (R3
// eth1 / R4 eth1) and a passive side (R4 eth2). See
// backend/tests/fixtures/ospf-real.json for the lab; the Simulator prints
// the same output (backend/tests/test_sim_ospf.py).
import { describe, expect, it } from "vitest";
import {
  parseOspfIfacesJson,
  parseOspfIfacesText,
  parseOspfJson,
  parseOspfNeighborsJson,
  parseOspfNeighborsText,
  parseOspfText,
} from "./vyos";

const files = import.meta.glob("./fixtures/vyos-real/ospf/*.txt", { query: "?raw", import: "default", eager: true });
const out = (router: string, command: string): string => {
  const slug = command.replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^_|_$/g, "");
  const text = files[`./fixtures/vyos-real/ospf/${router}__${slug}.txt`];
  if (typeof text !== "string") throw new Error(`no capture for ${router}: ${command}`);
  return text;
};
const json = (router: string, what: string) => out(router, `vtysh -c "show ip ospf ${what}json"`);
const ROUTERS = ["R1", "R2", "R3", "R4"];
const sortBy = <T,>(xs: T[], key: (x: T) => string) => [...xs].sort((a, b) => key(a).localeCompare(key(b)));

describe("real OSPF output", () => {
  it.each(ROUTERS)("%s: the JSON and text parsers agree", (r) => {
    expect(parseOspfText(out(r, "show ip ospf"))).toEqual(parseOspfJson(json(r, "")));
    const key = (i: { name: string }) => i.name;
    expect(sortBy(parseOspfIfacesText(out(r, "show ip ospf interface")) as never[], key)).toEqual(
      sortBy(parseOspfIfacesJson(json(r, "interface ")) as never[], key),
    );
    const nkey = (n: { routerId: string; iface: string | null }) => `${n.iface}/${n.routerId}`;
    expect(sortBy(parseOspfNeighborsText(out(r, "show ip ospf neighbor")) as never[], nkey)).toEqual(
      sortBy(parseOspfNeighborsJson(json(r, "neighbor ")) as never[], nkey),
    );
  });

  it("reads the routers' roles", () => {
    expect(parseOspfJson(json("R1", ""))).toMatchObject({ routerId: "1.1.1.1", isAsbr: true });
    expect(parseOspfJson(json("R2", ""))).toMatchObject({
      routerId: "2.2.2.2",
      isAsbr: false,
      areaTypes: { "0.0.0.0": "normal", "0.0.0.1": "normal" },
    });
  });

  it("sees the passive side and the MTU mismatch", () => {
    const r4 = Object.fromEntries((parseOspfIfacesJson(json("R4", "interface ")) as { name: string }[]).map((i) => [i.name, i]));
    expect(r4.eth2).toMatchObject({ passive: true, area: "0.0.0.0" });
    expect(r4.eth0).toMatchObject({ mtu: 1400, passive: false });
  });

  it("sees the adjacency an MTU mismatch leaves stuck, from both ends", () => {
    const r4 = parseOspfNeighborsJson(json("R4", "neighbor ")) as { routerId: string; iface: string; state: string }[];
    const r1 = parseOspfNeighborsJson(json("R1", "neighbor ")) as { routerId: string; iface: string; state: string }[];
    expect(r4.find((n) => n.iface === "eth0")).toMatchObject({ routerId: "1.1.1.1", state: "ExStart" });
    expect(r1.find((n) => n.iface === "eth1")).toMatchObject({ routerId: "4.4.4.4", state: "Exchange" });
  });
});

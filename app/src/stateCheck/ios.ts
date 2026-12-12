/**
 * Cisco IOS state collection: which commands to run, and parsers that turn
 * their output into DeviceFacts. Written against the lab's 7200 (IOS
 * 15.2(4)S6); the Simulator prints the same text, so both read alike.
 *
 * States and network types come out in FRR's words ("Full", "2-Way",
 * "DROther", "POINTOPOINT"), so the checks compare a Cisco end of a link
 * with a VyOS one without caring which is which.
 */

import { normalizeArea } from "./areas";
import type { AreaType, DeviceFacts, IfaceFact, OspfFact, OspfIfaceFact, OspfNeighborFact, RawOutput } from "./types";

export const IOS_COMMANDS = {
  ifacesBrief: "show ip interface brief",
  ifaces: "show interfaces",
  // The IP MTU (`ip mtu`), which is what OSPF compares; `show interfaces`
  // prints the hardware MTU. Also the only one listing secondary addresses.
  ipIfaces: "show ip interface",
  ospf: "show ip ospf",
  ospfIf: "show ip ospf interface",
  ospfNbr: "show ip ospf neighbor",
} as const;

export const IOS_COMMAND_LIST: string[] = Object.values(IOS_COMMANDS);

// ---------------------------------------------------------------- helpers

/** "% Invalid input detected…", "% Ambiguous command…": the command didn't run. */
const isError = (output: string) => /^\s*%/.test(output);

/** IOS prints nothing at all for `show ip ospf …` when no process runs. */
const isEmpty = (output: string) => output.trim() === "";

const HEAD = /^(\S+) is (up|down|administratively down|deleted), line protocol is (\w+)/;

/** Split output into one block per interface, at its "X is up, line protocol is up" line. */
function blocks(output: string): { name: string; status: string; protocol: string; body: string }[] {
  const out: {
    name: string;
    status: string;
    protocol: string;
    body: string;
  }[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(HEAD);
    if (m) out.push({ name: m[1], status: m[2], protocol: m[3], body: "" });
    else if (out.length > 0) out[out.length - 1].body += `${line}\n`;
  }
  return out;
}

const state = (status: string, protocol: string) => ({
  adminUp: status !== "administratively down",
  operUp: status === "up" && protocol === "up",
});

const ADJACENCY: Record<string, string> = {
  FULL: "Full",
  "2WAY": "2-Way",
  EXSTART: "ExStart",
  EXCHANGE: "Exchange",
  LOADING: "Loading",
  INIT: "Init",
  ATTEMPT: "Attempt",
  DOWN: "Down",
};

const IFACE_STATE: Record<string, string> = {
  DR: "DR",
  BDR: "Backup",
  DROTHER: "DROther",
  POINT_TO_POINT: "Point-To-Point",
  LOOPBACK: "Loopback",
  WAITING: "Waiting",
  DOWN: "Down",
};

const NETWORK_TYPE: Record<string, string> = {
  POINT_TO_POINT: "POINTOPOINT",
  POINT_TO_MULTIPOINT: "POINTOMULTIPOINT",
  NON_BROADCAST: "NBMA",
  VIRTUAL_LINK: "VIRTUALLINK",
};

// ---------------------------------------------------------------- interfaces

/** `show interfaces`: state, primary address, description and (hardware) MTU. */
export function parseIosInterfaces(output: string): IfaceFact[] | null {
  if (isError(output)) return null;
  const bs = blocks(output);
  if (bs.length === 0) return null;
  return bs.map((b) => ({
    name: b.name,
    addrs: [...b.body.matchAll(/^\s*Internet address is (\d+\.\d+\.\d+\.\d+\/\d+)/gm)].map((m) => m[1]),
    ...state(b.status, b.protocol),
    mtu: Number(b.body.match(/^\s*MTU (\d+) bytes/m)?.[1] ?? NaN) || null,
    description: b.body.match(/^\s*Description: (.*?)\s*$/m)?.[1] || undefined,
  }));
}

/** `show ip interface brief`. It has no masks, so no addresses: the
 *  fallback when `show interfaces` can't be read.
 *
 *  Interface              IP-Address      OK? Method Status                Protocol
 *  FastEthernet0/0        10.0.12.1       YES manual up                    up
 *  FastEthernet1/1        unassigned      YES unset  administratively down down
 */
export function parseIosInterfacesBrief(output: string): IfaceFact[] | null {
  if (!/^Interface\s+IP-Address\s+OK\?\s+Method\s+Status\s+Protocol/m.test(output)) return null;
  const out: IfaceFact[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+\S+\s+(?:YES|NO)\s+\S+\s+(up|down|administratively down|deleted)\s+(\w+)/);
    if (m) out.push({ name: m[1], addrs: [], ...state(m[2], m[3]), mtu: null });
  }
  return out;
}

/** `show ip interface`: every address (secondaries too) and the IP MTU. */
export function parseIosIpInterfaces(output: string): Map<string, { addrs: string[]; mtu: number | null }> | null {
  if (isError(output)) return null;
  const bs = blocks(output);
  if (bs.length === 0) return null;
  return new Map(
    bs.map((b) => [
      b.name,
      {
        addrs: [...b.body.matchAll(/^\s*(?:Internet address is|Secondary address) (\d+\.\d+\.\d+\.\d+\/\d+)/gm)].map(
          (m) => m[1],
        ),
        mtu: Number(b.body.match(/^\s*MTU is (\d+) bytes/m)?.[1] ?? NaN) || null,
      },
    ]),
  );
}

// ---------------------------------------------------------------- OSPF

interface OspfProcess {
  routerId: string | null;
  isAsbr: boolean;
  areaTypes: Record<string, AreaType>;
}

/** `show ip ospf`. With several processes, the first one's router ID is
 *  kept and all their areas are merged (the checks model one process per
 *  router, as the Simulator does). Areas are listed as "Area BACKBONE(0)" / "Area 1", each
 *  followed by "It is a stub area" or "It is a NSSA area" when it is one. */
export function parseIosOspf(output: string): OspfProcess | "not-running" | null {
  if (isEmpty(output)) return "not-running";
  const rid = output.match(/Routing Process "ospf \d+" with ID (\d+\.\d+\.\d+\.\d+)/);
  if (!rid) return null;
  const areaTypes: Record<string, AreaType> = {};
  let area: string | null = null;
  for (const line of output.split(/\r?\n/)) {
    const a = line.match(/^\s*Area (?:BACKBONE\(([\d.]+)\)|([\d.]+))\s*$/);
    if (a) {
      area = normalizeArea(a[1] ?? a[2]);
      if (area) areaTypes[area] = "normal";
    } else if (area && /^\s*It is a stub area/.test(line)) areaTypes[area] = "stub";
    else if (area && /^\s*It is a NSSA area/.test(line)) areaTypes[area] = "nssa";
  }
  return {
    routerId: rid[1],
    isAsbr: /It is an (?:area border and )?autonomous system boundary router/.test(output),
    areaTypes,
  };
}

/** `show ip ospf interface`, one block per OSPF interface:
 *
 *  FastEthernet1/0 is up, line protocol is up
 *    Internet Address 10.0.23.1/30, Area 1, Attached via Interface Enable
 *    Process ID 1, Router ID 2.2.2.2, Network Type BROADCAST, Cost: 50
 *    Transmit Delay is 1 sec, State BDR, Priority 1
 *      No Hellos (Passive interface)
 */
export function parseIosOspfInterfaces(output: string): OspfIfaceFact[] | "not-running" | null {
  if (isEmpty(output)) return "not-running";
  if (isError(output)) return null;
  const bs = blocks(output);
  if (bs.length === 0) return null;
  const out: OspfIfaceFact[] = [];
  for (const b of bs) {
    const addr = b.body.match(/Internet Address (\d+\.\d+\.\d+\.\d+\/\d+), Area ([\d.]+)/);
    const area = addr ? normalizeArea(addr[2]) : null;
    if (!addr || !area) continue;
    const st = b.body.match(/\bState ([A-Z_]+)/)?.[1];
    const type = b.body.match(/Network Type ([A-Z_]+)/)?.[1];
    out.push({
      name: b.name,
      area,
      ip: addr[1],
      cost: num(b.body.match(/Cost: (\d+)/)?.[1]),
      // A loopback has no State line.
      state: st ? (IFACE_STATE[st] ?? st) : type === "LOOPBACK" ? "Loopback" : null,
      passive: /No Hellos \(Passive interface\)/.test(b.body),
      // IOS doesn't print it here; the interface list carries the IP MTU.
      mtu: null,
      networkType: type ? (NETWORK_TYPE[type] ?? type) : null,
    });
  }
  return out;
}

/** `show ip ospf neighbor`:
 *
 *  Neighbor ID     Pri   State           Dead Time   Address         Interface
 *  3.3.3.3          50   FULL/DR         00:00:37    10.0.0.3        FastEthernet2/0
 *  1.1.1.1           0   FULL/  -        00:00:38    10.0.12.1       FastEthernet0/0
 */
export function parseIosOspfNeighbors(output: string): OspfNeighborFact[] | "not-running" | null {
  if (isEmpty(output)) return "not-running";
  if (!/Neighbor ID\s+Pri\s+State\s+Dead Time\s+Address\s+Interface/.test(output)) return null;
  const out: OspfNeighborFact[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^(\d+\.\d+\.\d+\.\d+)\s+\d+\s+([A-Z0-9]+)\/\s*\S+\s+\S+\s+(\d+\.\d+\.\d+\.\d+)\s+(\S+)\s*$/);
    if (m)
      out.push({
        routerId: m[1],
        state: ADJACENCY[m[2]] ?? m[2],
        address: m[3],
        iface: m[4],
      });
  }
  return out;
}

function num(s: string | undefined): number | null {
  const n = Number(s ?? NaN);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------- assemble

/** Build DeviceFacts from a Cisco IOS batch's outputs (keyed by command). */
export function parseIos(raw: RawOutput[]): DeviceFacts {
  const byCmd = new Map<string, string>();
  for (const r of raw) if (!byCmd.has(r.command)) byCmd.set(r.command, r.output);
  const out = (cmd: string) => byCmd.get(cmd) ?? "";
  const notes: string[] = [];

  const interfaces =
    parseIosInterfaces(out(IOS_COMMANDS.ifaces)) ?? parseIosInterfacesBrief(out(IOS_COMMANDS.ifacesBrief));
  const ip = parseIosIpInterfaces(out(IOS_COMMANDS.ipIfaces));
  if (!interfaces) notes.push("Couldn't read the interface list.");
  else if (!ip) notes.push("Couldn't read the IP settings of the interfaces (addresses and IP MTU).");
  for (const i of interfaces ?? []) {
    const extra = ip?.get(i.name);
    i.addrs = extra?.addrs ?? i.addrs;
    // Without the IP MTU, leave MTU unknown rather than compare the
    // hardware one, which an `ip mtu` mismatch doesn't change.
    i.mtu = extra?.mtu ?? null;
  }

  const proc = parseIosOspf(out(IOS_COMMANDS.ospf));
  const ifaces = parseIosOspfInterfaces(out(IOS_COMMANDS.ospfIf));
  const nbrs = parseIosOspfNeighbors(out(IOS_COMMANDS.ospfNbr));
  let ospf: OspfFact | null = null;
  const running = (proc !== null && proc !== "not-running") || (Array.isArray(ifaces) && ifaces.length > 0);
  if (running) {
    if (proc === null) notes.push("Couldn't read the OSPF process summary.");
    if (ifaces === null) notes.push("Couldn't read OSPF interfaces.");
    if (nbrs === null) notes.push("Couldn't read OSPF neighbors.");
    const p = proc && proc !== "not-running" ? proc : null;
    ospf = {
      routerId: p?.routerId ?? null,
      isAsbr: p?.isAsbr ?? false,
      areaTypes: p?.areaTypes ?? {},
      interfaces: Array.isArray(ifaces) ? ifaces : [],
      neighbors: Array.isArray(nbrs) ? nbrs : [],
    };
  } else if (proc === null && ifaces === null && nbrs === null) {
    notes.push("Couldn't read any OSPF state.");
  }

  return { interfaces: interfaces ?? [], ospf, raw, notes };
}

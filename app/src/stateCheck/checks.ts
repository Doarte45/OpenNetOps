/**
 * Deterministic checks over collected device facts. Because the canvas knows
 * which interfaces are cabled together, most checks compare the two ends of
 * a link: both up, same subnet, same MTU, same OSPF area, adjacency formed.
 * Nothing here calls an LLM; the summary is written afterwards from these
 * findings.
 */

import type { OnopsLink, OnopsNode } from "../editor/topologyStore";
import { areaLabel, ifaceKey } from "./areas";
import {
  worst,
  type DeviceFacts,
  type DeviceResult,
  type Evidence,
  type Finding,
  type Health,
  type IfaceFact,
  type OspfIfaceFact,
  type OspfLens,
  type OspfNeighborFact,
  type Severity,
  type Snapshot,
} from "./types";

// ---------------------------------------------------------------- IPv4 math

function ipToInt(ip: string): number | null {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function parseCidr(cidr: string): { ip: number; prefix: number } | null {
  const [a, b] = cidr.split("/");
  const ip = ipToInt(a);
  const prefix = Number(b);
  if (ip === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  return { ip, prefix };
}

function mask(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/** Each address falls inside the other's subnet. */
export function sameSubnet(a: string, b: string): boolean {
  const x = parseCidr(a);
  const y = parseCidr(b);
  if (!x || !y) return false;
  return (
    ((x.ip & mask(x.prefix)) >>> 0) === ((y.ip & mask(x.prefix)) >>> 0) &&
    ((y.ip & mask(y.prefix)) >>> 0) === ((x.ip & mask(y.prefix)) >>> 0)
  );
}

const hostOf = (cidr: string) => cidr.split("/")[0];
/** Addresses worth comparing across a link (no loopback / link-local). */
const usable = (addrs: string[]) =>
  addrs.filter((a) => !a.startsWith("127.") && !a.startsWith("169.254."));

// ---------------------------------------------------------------- helpers

const EXCHANGE_STUCK = new Set(["exstart", "exchange"]);

const norm = (s: string | undefined | null) => (s ?? "").trim().toLowerCase();

function findIface(facts: DeviceFacts, name: string | undefined): IfaceFact | null {
  if (!name) return null;
  return facts.interfaces.find((i) => ifaceKey(i.name) === ifaceKey(name)) ?? null;
}

function findOspfIface(facts: DeviceFacts, name: string | undefined): OspfIfaceFact | null {
  if (!name || !facts.ospf) return null;
  return facts.ospf.interfaces.find((i) => ifaceKey(i.name) === ifaceKey(name)) ?? null;
}

function ifaceLine(i: IfaceFact | null): string {
  if (!i) return "not present";
  const st = `${i.adminUp === false ? "admin-down" : "up"}/${i.operUp ? "up" : "down"}`;
  return `${i.name}  ${i.addrs.join(", ") || "-"}  ${st}${i.mtu ? `  mtu ${i.mtu}` : ""}`;
}

function ospfLine(o: OspfIfaceFact | null): string {
  if (!o) return "OSPF not enabled";
  return [
    `${o.name}  area ${o.area}`,
    o.state ? `state ${o.state}` : "",
    o.cost !== null ? `cost ${o.cost}` : "",
    o.mtu ? `mtu ${o.mtu}` : "",
    o.passive ? "passive" : "",
  ]
    .filter(Boolean)
    .join("  ");
}

function nbrLine(n: OspfNeighborFact | null, iface: string): string {
  return n ? `${n.routerId}  ${n.state}  ${n.address ?? ""}  ${n.iface ?? ""}`.trim() : `no neighbor on ${iface}`;
}

// ---------------------------------------------------------------- checks

interface LinkEnd {
  node: OnopsNode;
  iface: string;
  facts: DeviceFacts;
}

export interface CheckInput {
  nodes: OnopsNode[];
  links: OnopsLink[];
  /** Keyed by node id. */
  devices: Record<string, DeviceResult>;
}

export function runChecks(input: CheckInput): Omit<Snapshot, "at" | "durationMs"> {
  const { nodes, links, devices } = input;
  const findings: Finding[] = [];
  const add = (
    severity: Severity,
    key: string,
    title: string,
    detail: string,
    nodeIds: string[],
    linkIds: string[],
    evidence: Evidence[] = [],
    chip?: string,
  ) => findings.push({ id: key, severity, title, detail, nodeIds, linkIds, evidence, chip });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const factsOf = (id: string): DeviceFacts | null => {
    const d = devices[id];
    return d?.status === "ok" ? d.facts : null;
  };

  // -- per device
  for (const d of Object.values(devices)) {
    if (d.status === "failed") {
      add("err", `unreachable:${d.nodeId}`, `Couldn't reach ${d.name}`, d.error, [d.nodeId], []);
    } else if (d.status === "ok" && d.facts.notes.length > 0) {
      add(
        "info",
        `parse:${d.nodeId}`,
        `Some of ${d.name}'s output couldn't be read`,
        d.facts.notes.join(" ") + " The raw output is in the device details.",
        [d.nodeId],
        [],
      );
    }
  }
  // End hosts aren't worth a "not checked" note; routers and switches are.
  const skipped = Object.values(devices).filter((d) => d.status === "skipped" && !d.quiet);
  if (skipped.length > 0) {
    const byReason = new Map<string, string[]>();
    for (const d of skipped) {
      if (d.status !== "skipped") continue;
      byReason.set(d.reason, [...(byReason.get(d.reason) ?? []), d.name]);
    }
    for (const [reason, names] of byReason) {
      add(
        "info",
        `skipped:${reason}`,
        `${names.length === 1 ? names[0] : `${names.length} devices`} not checked`,
        `${reason}${names.length > 1 ? `: ${names.join(", ")}` : ""}.`,
        skipped.filter((d) => names.includes(d.name)).map((d) => d.nodeId),
        [],
      );
    }
  }

  // -- per link
  for (const l of links) {
    const sNode = nodeById.get(l.source);
    const tNode = nodeById.get(l.target);
    const sFacts = factsOf(l.source);
    const tFacts = factsOf(l.target);
    if (!sNode || !tNode || !sFacts || !tFacts || !l.source_interface || !l.target_interface) continue;
    checkLink(
      l,
      { node: sNode, iface: l.source_interface, facts: sFacts },
      { node: tNode, iface: l.target_interface, facts: tFacts },
      add,
    );
  }

  // -- OSPF across the topology
  const ospf = buildOspfLens(nodes, links, devices);
  if (ospf) checkOspfTopology(ospf, nodes, devices, add);

  // -- health roll-up
  const linkHealth: Record<string, Health> = {};
  for (const l of links) {
    const checked = !!factsOf(l.source) && !!factsOf(l.target);
    linkHealth[l.id] = checked ? "ok" : "unknown";
  }
  const nodeHealth: Record<string, Health> = {};
  for (const d of Object.values(devices)) {
    if (d.status === "skipped" && d.quiet) continue; // end hosts: no badge
    nodeHealth[d.nodeId] = d.status === "ok" ? "ok" : d.status === "failed" ? "err" : "unknown";
  }
  for (const f of findings) {
    // "Not checked" / "couldn't parse" notes don't colour the canvas.
    if (f.severity === "info") continue;
    for (const id of f.linkIds) linkHealth[id] = worst(linkHealth[id] ?? "ok", f.severity);
    for (const id of f.nodeIds) {
      if (nodeHealth[id] === "unknown") continue;
      nodeHealth[id] = worst(nodeHealth[id] ?? "ok", f.severity);
    }
  }

  const order: Record<Severity, number> = { err: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { devices, findings, linkHealth, nodeHealth, ospf };
}

type AddFn = (
  severity: Severity,
  key: string,
  title: string,
  detail: string,
  nodeIds: string[],
  linkIds: string[],
  evidence?: Evidence[],
  chip?: string,
) => void;

function checkLink(l: OnopsLink, a: LinkEnd, b: LinkEnd, add: AddFn) {
  const ids = [a.node.id, b.node.id];
  const where = `${a.node.name} ${a.iface} ↔ ${b.node.name} ${b.iface}`;
  const ia = findIface(a.facts, a.iface);
  const ib = findIface(b.facts, b.iface);
  const ifEvidence = (): Evidence[] => [
    { device: a.node.name, command: "interfaces", excerpt: ifaceLine(ia) },
    { device: b.node.name, command: "interfaces", excerpt: ifaceLine(ib) },
  ];

  for (const [end, i] of [
    [a, ia],
    [b, ib],
  ] as const) {
    if (!i && end.facts.interfaces.length > 0) {
      add(
        "warn",
        `noiface:${l.id}:${end.node.id}`,
        `${end.node.name} has no interface ${end.iface}`,
        `The canvas cables ${where}, but ${end.node.name} doesn't report an interface called ${end.iface}.`,
        ids,
        [l.id],
        [],
        "no iface",
      );
      return;
    }
  }
  if (!ia || !ib) return;

  // Link state. One end admin-down explains the other end being down.
  const adminDown = [a, b].filter((_, k) => [ia, ib][k].adminUp === false);
  if (adminDown.length > 0) {
    const names = adminDown.map((e) => `${e.node.name} ${e.iface}`).join(" and ");
    add(
      "warn",
      `admindown:${l.id}`,
      `${names} ${adminDown.length > 1 ? "are" : "is"} administratively down`,
      `${where} can't pass traffic while ${names} ${adminDown.length > 1 ? "are" : "is"} disabled.`,
      ids,
      [l.id],
      ifEvidence(),
      "disabled",
    );
    return;
  }
  if (ia.operUp === false || ib.operUp === false) {
    add(
      "err",
      `down:${l.id}`,
      `Link down: ${where}`,
      "Both ends are enabled but the link has no carrier. Check the cable in GNS3, or that the other node is running.",
      ids,
      [l.id],
      ifEvidence(),
      "down",
    );
    return;
  }

  // Addressing.
  const aa = usable(ia.addrs);
  const ba = usable(ib.addrs);
  if (aa.length > 0 && ba.length > 0) {
    const dup = aa.map(hostOf).find((x) => ba.map(hostOf).includes(x));
    if (dup) {
      add(
        "err",
        `dupip:${l.id}`,
        `Duplicate address ${dup} on ${where}`,
        "Both ends use the same IP address.",
        ids,
        [l.id],
        ifEvidence(),
        "dup IP",
      );
    } else if (!aa.some((x) => ba.some((y) => sameSubnet(x, y)))) {
      add(
        "err",
        `subnet:${l.id}`,
        `Subnet mismatch on ${where}`,
        `${a.node.name} has ${aa.join(", ")} and ${b.node.name} has ${ba.join(", ")}: they aren't in the same subnet, so the two ends can't talk.`,
        ids,
        [l.id],
        ifEvidence(),
        "subnet ≠",
      );
    }
  }

  const mtuMismatch = ia.mtu !== null && ib.mtu !== null && ia.mtu !== ib.mtu;

  // OSPF.
  const oa = findOspfIface(a.facts, a.iface);
  const ob = findOspfIface(b.facts, b.iface);
  const ospfEvidence = (): Evidence[] => [
    { device: a.node.name, command: "show ip ospf interface", excerpt: ospfLine(oa) },
    { device: b.node.name, command: "show ip ospf interface", excerpt: ospfLine(ob) },
  ];

  if (oa && ob) {
    if (oa.area !== ob.area) {
      add(
        "err",
        `area:${l.id}`,
        `OSPF area mismatch on ${where}`,
        `${a.node.name} puts ${a.iface} in area ${oa.area} and ${b.node.name} puts ${b.iface} in area ${ob.area}. Routers only form an adjacency inside one area, so nothing is exchanged over this link.`,
        ids,
        [l.id],
        ospfEvidence(),
        `area ${areaLabel(oa.area)} ≠ ${areaLabel(ob.area)}`,
      );
      return;
    }
    if (oa.passive !== ob.passive) {
      const p = oa.passive ? a : b;
      add(
        "warn",
        `passive:${l.id}`,
        `OSPF passive on one end of ${where}`,
        `${p.node.name} ${p.iface} is passive, so it never sends hellos and no adjacency forms over this link.`,
        ids,
        [l.id],
        ospfEvidence(),
        "passive",
      );
      return;
    }
    if (oa.passive && ob.passive) return;

    const na = neighborOn(a.facts, a.iface, b.facts, ib);
    const nb = neighborOn(b.facts, b.iface, a.facts, ia);
    // Full is healthy; 2-Way only between two DROthers (on a two-router
    // segment one of them must be DR, so 2-Way there means stuck).
    const bothDrOther = norm(oa.state) === "drother" && norm(ob.state) === "drother";
    const isHealthy = (n: OspfNeighborFact) =>
      norm(n.state) === "full" || (norm(n.state) === "2-way" && bothDrOther);
    const seen = [na, nb].filter((n): n is OspfNeighborFact => !!n);
    const healthy = seen.length > 0 && seen.every(isHealthy);
    if (healthy) {
      if (mtuMismatch) addMtu(l, where, ia, ib, ids, add, ifEvidence());
      return;
    }
    const evidence: Evidence[] = [
      ...ospfEvidence(),
      { device: a.node.name, command: "show ip ospf neighbor", excerpt: nbrLine(na, a.iface) },
      { device: b.node.name, command: "show ip ospf neighbor", excerpt: nbrLine(nb, b.iface) },
    ];
    // Report the least advanced side (ExStart beats 2-Way).
    const stuck = seen.filter((n) => !isHealthy(n)).sort((x, y) => adjRank(x.state) - adjRank(y.state))[0];
    const typeMismatch =
      oa.networkType && ob.networkType && norm(oa.networkType) !== norm(ob.networkType);
    if (mtuMismatch && (!stuck || EXCHANGE_STUCK.has(norm(stuck.state)))) {
      add(
        "err",
        `ospfmtu:${l.id}`,
        stuck
          ? `OSPF stuck in ${stuck.state} on ${where}: MTU mismatch`
          : `No OSPF adjacency on ${where}: MTU mismatch`,
        `MTU is ${ia.mtu} on ${a.node.name} ${a.iface} and ${ib.mtu} on ${b.node.name} ${b.iface}. OSPF refuses to exchange databases with a neighbor whose MTU differs, so the adjacency never reaches Full. Make the MTUs match (or set ip ospf mtu-ignore on both ends).`,
        ids,
        [l.id],
        [...evidence, ...ifEvidence()],
        stuck ? stuck.state : "MTU ≠",
      );
    } else if (stuck) {
      add(
        "warn",
        `ospfstuck:${l.id}`,
        `OSPF adjacency stuck in ${stuck.state} on ${where}`,
        stuckDetail(stuck.state, a, b, oa, ob, !!typeMismatch),
        ids,
        [l.id],
        evidence,
        stuck.state,
      );
    } else {
      add(
        "err",
        `noadj:${l.id}`,
        `No OSPF adjacency on ${where}`,
        `Both ends run OSPF in area ${oa.area}, but neither sees the other.${typeMismatch ? ` The network types differ (${oa.networkType} vs ${ob.networkType}).` : " Common causes: different hello/dead timers, authentication, or the subnet not matching."}`,
        ids,
        [l.id],
        evidence,
        "no adj",
      );
    }
    return;
  }

  if ((oa && !oa.passive && !ob) || (ob && !ob.passive && !oa)) {
    const on = oa ? a : b;
    const off = oa ? b : a;
    add(
      "warn",
      `ospfonesided:${l.id}`,
      `OSPF only on one end of ${where}`,
      `${on.node.name} runs OSPF on ${on.iface}, but ${off.node.name} doesn't on ${off.iface}${off.facts.ospf ? "" : " (OSPF isn't running there at all)"}.`,
      ids,
      [l.id],
      ospfEvidence(),
      "OSPF one end",
    );
    return;
  }

  if (mtuMismatch) addMtu(l, where, ia, ib, ids, add, ifEvidence());
}

/** Why an adjacency might be stuck in `state`, given what both ends report. */
function stuckDetail(
  state: string,
  a: LinkEnd,
  b: LinkEnd,
  oa: OspfIfaceFact,
  ob: OspfIfaceFact,
  typeMismatch: boolean,
): string {
  const parts: string[] = ["The routers see each other but the adjacency isn't Full."];
  const waiting = [
    [a, oa],
    [b, ob],
  ].filter(([, o]) => norm((o as OspfIfaceFact).state) === "waiting");
  if (waiting.length > 0) {
    parts.push(
      `${waiting.map(([e]) => `${(e as LinkEnd).node.name} ${(e as LinkEnd).iface}`).join(" and ")} ${waiting.length > 1 ? "are" : "is"} still in Waiting (electing a DR, which takes up to the dead interval after OSPF starts). If the routers just booted, check again in a minute.`,
    );
  }
  const st = norm(state);
  if (st === "exstart" || st === "exchange") {
    parts.push("Stuck exchanging databases with matching MTUs usually means duplicate router IDs or DD packets being dropped.");
  } else if (st === "init") {
    parts.push("Only one side hears the other: look for a one-way link, a filter, or mismatched authentication.");
  } else if (st === "2-way" && waiting.length === 0) {
    parts.push("On a two-router segment one of them should become DR; check the OSPF priorities (both 0 means neither can).");
  }
  if (typeMismatch) parts.push(`The network types differ (${oa.networkType} vs ${ob.networkType}).`);
  return parts.join(" ");
}

const ADJ_ORDER = ["down", "attempt", "init", "2-way", "exstart", "exchange", "loading", "full"];
const adjRank = (s: string) => {
  const i = ADJ_ORDER.indexOf(norm(s));
  return i < 0 ? 0 : i;
};

function addMtu(
  l: OnopsLink,
  where: string,
  ia: IfaceFact,
  ib: IfaceFact,
  ids: string[],
  add: AddFn,
  evidence: Evidence[],
) {
  add(
    "warn",
    `mtu:${l.id}`,
    `MTU mismatch on ${where}`,
    `MTU is ${ia.mtu} on one end and ${ib.mtu} on the other. Large packets will be dropped one way.`,
    ids,
    [l.id],
    evidence,
    "MTU ≠",
  );
}

/** The neighbor `facts` hears on `iface` that is the router at the other end
 *  (matched by its address on the link, or failing that, the only neighbor
 *  on that interface). */
function neighborOn(
  facts: DeviceFacts,
  iface: string,
  otherFacts: DeviceFacts,
  otherIface: IfaceFact | null,
): OspfNeighborFact | null {
  const nbrs = facts.ospf?.neighbors.filter((n) => ifaceKey(n.iface) === ifaceKey(iface)) ?? [];
  if (nbrs.length === 0) return null;
  const otherIps = (otherIface?.addrs ?? []).map(hostOf);
  const otherRid = otherFacts.ospf?.routerId;
  return (
    nbrs.find((n) => (n.address && otherIps.includes(n.address)) || (otherRid && n.routerId === otherRid)) ??
    (nbrs.length === 1 ? nbrs[0] : null)
  );
}

// ---------------------------------------------------------------- OSPF lens

const BACKBONE = "0.0.0.0";

export function buildOspfLens(
  nodes: OnopsNode[],
  links: OnopsLink[],
  devices: Record<string, DeviceResult>,
): OspfLens | null {
  const ospfOf = (id: string) => {
    const d = devices[id];
    return d?.status === "ok" ? d.facts.ospf : null;
  };
  const anyOspf = Object.keys(devices).some((id) => ospfOf(id));
  if (!anyOspf) return null;

  const linkAreas: OspfLens["linkAreas"] = {};
  const linked = new Map<string, Set<string>>(); // nodeId -> ifaces on links
  for (const l of links) {
    const area = (id: string, iface?: string) =>
      ospfOf(id)?.interfaces.find((i) => ifaceKey(i.name) === ifaceKey(iface))?.area ?? null;
    linkAreas[l.id] = { source: area(l.source, l.source_interface), target: area(l.target, l.target_interface) };
    for (const [id, iface] of [
      [l.source, l.source_interface],
      [l.target, l.target_interface],
    ] as const) {
      if (!iface) continue;
      if (!linked.has(id)) linked.set(id, new Set());
      linked.get(id)!.add(ifaceKey(iface));
    }
  }

  const nodeAreas: OspfLens["nodeAreas"] = {};
  const nodeExtras: OspfLens["nodeExtras"] = {};
  const abrs: string[] = [];
  const asbrs: string[] = [];
  const areaTypes: OspfLens["areaTypes"] = {};
  const areaRouters: OspfLens["areaRouters"] = {};
  const nameOf = new Map(nodes.map((n) => [n.id, n.name]));
  for (const id of Object.keys(devices)) {
    const o = ospfOf(id);
    if (!o) continue;
    const areas = [...new Set(o.interfaces.map((i) => i.area))].sort(compareAreas);
    nodeAreas[id] = areas;
    nodeExtras[id] = o.interfaces
      .filter((i) => !linked.get(id)?.has(ifaceKey(i.name)))
      .map((i) => ({ iface: i.name, area: i.area, ip: i.ip, passive: i.passive }));
    if (areas.length > 1) abrs.push(id);
    if (o.isAsbr) asbrs.push(id);
    for (const [a, t] of Object.entries(o.areaTypes)) if (t !== "normal" || !areaTypes[a]) areaTypes[a] = t;
    for (const a of areas) areaRouters[a] = [...(areaRouters[a] ?? []), nameOf.get(id) ?? id];
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  for (const a of Object.keys(areaRouters)) areaRouters[a].sort(byName);
  const areas = Object.keys(areaRouters).sort(compareAreas);
  for (const a of areas) areaTypes[a] ??= "normal";
  return { linkAreas, nodeAreas, nodeExtras, abrs, asbrs, areas, areaTypes, areaRouters };
}

function compareAreas(a: string, b: string): number {
  return (ipToInt(a) ?? 0) - (ipToInt(b) ?? 0);
}

function checkOspfTopology(
  lens: OspfLens,
  nodes: OnopsNode[],
  devices: Record<string, DeviceResult>,
  add: AddFn,
) {
  const nameOf = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;

  // Duplicate router IDs.
  const byRid = new Map<string, string[]>();
  for (const d of Object.values(devices)) {
    const rid = d.status === "ok" ? d.facts.ospf?.routerId : null;
    if (rid) byRid.set(rid, [...(byRid.get(rid) ?? []), d.nodeId]);
  }
  for (const [rid, ids] of byRid) {
    if (ids.length < 2) continue;
    add(
      "err",
      `duprid:${rid}`,
      `Duplicate OSPF router ID ${rid}`,
      `${ids.map(nameOf).join(", ")} all use router ID ${rid}. Routers with the same ID corrupt each other's link-state database; give each a unique one.`,
      ids,
      [],
    );
  }

  // Every non-backbone area must touch area 0 through an ABR.
  if (lens.areas.length > 1 && !lens.areas.includes(BACKBONE)) {
    add(
      "warn",
      "nobackbone",
      "No backbone area",
      `OSPF runs in ${lens.areas.length} areas (${lens.areas.join(", ")}) but none is area 0, so routes don't pass between areas.`,
      Object.keys(lens.nodeAreas),
      [],
    );
    return;
  }
  for (const area of lens.areas) {
    if (area === BACKBONE) continue;
    const attached = Object.entries(lens.nodeAreas).some(([, as]) => as.includes(area) && as.includes(BACKBONE));
    if (attached) continue;
    const members = Object.entries(lens.nodeAreas)
      .filter(([, as]) => as.includes(area))
      .map(([id]) => id);
    add(
      "warn",
      `detached:${area}`,
      `Area ${areaLabel(area)} isn't connected to area 0`,
      `No router has interfaces in both area ${area} and the backbone, so ${members.map(nameOf).join(", ")} can't reach other areas (unless a virtual link is configured).`,
      members,
      [],
    );
  }
}

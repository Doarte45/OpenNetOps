/** Data model for "Check state": what we learned from each device, the
 *  problems found by comparing devices across the topology's links, and the
 *  per-link / per-node results the canvas lenses draw from. */

export type Severity = "err" | "warn" | "info";
export type Health = Severity | "ok" | "unknown";

/** One interface as the device reports it. */
export interface IfaceFact {
  name: string;
  /** IPv4 addresses in CIDR form ("10.0.12.1/30"). */
  addrs: string[];
  /** null when the source didn't say. */
  adminUp: boolean | null;
  operUp: boolean | null;
  mtu: number | null;
  description?: string;
}

export interface OspfIfaceFact {
  name: string;
  /** Dotted area id ("0.0.0.1"). */
  area: string;
  ip: string | null;
  cost: number | null;
  /** FRR interface state: DR, Backup, DROther, Point-To-Point, Loopback… */
  state: string | null;
  passive: boolean;
  mtu: number | null;
  networkType: string | null;
}

export interface OspfNeighborFact {
  routerId: string;
  /** Adjacency state without the role: Full, 2-Way, ExStart, Init… */
  state: string;
  /** The neighbor's address on the shared link. */
  address: string | null;
  /** Our interface the neighbor was heard on. */
  iface: string | null;
}

export type AreaType = "normal" | "stub" | "nssa";

export interface OspfFact {
  routerId: string | null;
  isAsbr: boolean;
  areaTypes: Record<string, AreaType>;
  interfaces: OspfIfaceFact[];
  neighbors: OspfNeighborFact[];
}

export interface RawOutput {
  command: string;
  output: string;
}

export interface DeviceFacts {
  interfaces: IfaceFact[];
  /** null: OSPF isn't running on the device. */
  ospf: OspfFact | null;
  /** Every command's output, for the evidence views. */
  raw: RawOutput[];
  /** What couldn't be parsed (shown in the device drill-down). */
  notes: string[];
}

export type DeviceResult =
  | { status: "ok"; nodeId: string; name: string; vendor: string; facts: DeviceFacts }
  | { status: "failed"; nodeId: string; name: string; vendor: string; error: string; raw: RawOutput[] }
  | { status: "skipped"; nodeId: string; name: string; vendor: string; reason: string; quiet?: boolean };

export interface Evidence {
  device: string;
  command: string;
  /** A few lines that show the problem. */
  excerpt: string;
}

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  /** Short label drawn on the link in the Health lens ("area ≠", "MTU"). */
  chip?: string;
  nodeIds: string[];
  linkIds: string[];
  evidence: Evidence[];
}

/** What the OSPF lens draws. */
export interface OspfLens {
  /** Area at each end of a link; null where that end isn't in OSPF. */
  linkAreas: Record<string, { source: string | null; target: string | null }>;
  /** Areas each router has interfaces in, sorted. */
  nodeAreas: Record<string, string[]>;
  /** OSPF interfaces that aren't on a canvas link (loopbacks, LANs). */
  nodeExtras: Record<string, { iface: string; area: string; ip: string | null; passive: boolean }[]>;
  abrs: string[];
  asbrs: string[];
  /** Every area seen, backbone first. */
  areas: string[];
  areaTypes: Record<string, AreaType>;
  /** Routers in each area, by name. */
  areaRouters: Record<string, string[]>;
}

export interface Snapshot {
  at: number;
  durationMs: number;
  /** Keyed by node id. */
  devices: Record<string, DeviceResult>;
  findings: Finding[];
  linkHealth: Record<string, Health>;
  nodeHealth: Record<string, Health>;
  /** null when no checked device runs OSPF. */
  ospf: OspfLens | null;
}

export const SEVERITY_RANK: Record<Health, number> = { err: 3, warn: 2, info: 1, ok: 0, unknown: -1 };

export function worst(a: Health, b: Health): Health {
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a;
}

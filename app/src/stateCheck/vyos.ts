/**
 * VyOS state collection: which commands to run, and parsers that turn their
 * output into DeviceFacts.
 *
 * VyOS routes with FRR, so OSPF state comes from FRR. We ask vtysh for JSON
 * first (stable to parse) and also run the op-mode text commands in the same
 * session as a fallback, for images where vtysh or `ip` aren't usable from
 * the login shell. Running both costs a few hundred ms; a second console
 * login would cost seconds.
 */

import type {
  AreaType,
  DeviceFacts,
  IfaceFact,
  OspfFact,
  OspfIfaceFact,
  OspfNeighborFact,
  RawOutput,
} from "./types";

export const VYOS_COMMANDS = {
  ifacesJson: "ip -j addr show",
  ifacesText: "show interfaces",
  ospfJson: 'vtysh -c "show ip ospf json"',
  ospfText: "show ip ospf",
  ospfIfJson: 'vtysh -c "show ip ospf interface json"',
  ospfIfText: "show ip ospf interface",
  ospfNbrJson: 'vtysh -c "show ip ospf neighbor json"',
  ospfNbrText: "show ip ospf neighbor",
  config: "show configuration commands | match ospf",
} as const;

export const VYOS_COMMAND_LIST: string[] = Object.values(VYOS_COMMANDS);

// ---------------------------------------------------------------- helpers

const DOTTED = /\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/;

/** "1" / "0.0.0.1" / "0.0.0.1 [Stub]" → "0.0.0.1". */
export function normalizeArea(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return intToDotted(raw);
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  const dotted = s.match(DOTTED);
  if (dotted) return dotted[1];
  const n = s.match(/^\d+/);
  return n ? intToDotted(Number(n[0])) : null;
}

function intToDotted(n: number): string {
  return [24, 16, 8, 0].map((sh) => (n >>> sh) & 255).join(".");
}

/** Area id for display: "0.0.0.1" → "1"; large ids stay dotted. */
export function areaLabel(area: string): string {
  const p = area.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isFinite(x))) return area;
  const n = ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
  return n < 65536 ? String(n) : area;
}

/** Parse command output as JSON if it is JSON; null otherwise (an error
 *  message, a shell refusing the command…). */
function asJson(output: string): unknown | null {
  const t = output.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

function isObj(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Text that means "OSPF isn't running here". */
function ospfNotRunning(output: string): boolean {
  return /ospf (instance|routing process) not (found|enabled)|ospf is not (enabled|configured)|no ospf/i.test(
    output,
  );
}

/** "Full/DR" → "Full", "2-Way/DROther" → "2-Way". */
export function adjacencyState(s: string): string {
  return s.split("/")[0].trim();
}

// ---------------------------------------------------------------- interfaces

/** `ip -j addr show`. */
export function parseIpJson(output: string): IfaceFact[] | null {
  const data = asJson(output);
  if (!Array.isArray(data)) return null;
  const out: IfaceFact[] = [];
  for (const i of data) {
    if (!isObj(i) || typeof i.ifname !== "string") continue;
    const flags: string[] = Array.isArray(i.flags) ? i.flags : [];
    const oper = typeof i.operstate === "string" ? i.operstate.toUpperCase() : "";
    out.push({
      // VLAN sub-interfaces show as "eth0.10@eth0".
      name: i.ifname.split("@")[0],
      addrs: (Array.isArray(i.addr_info) ? i.addr_info : [])
        .filter((a: any) => a?.family === "inet" && a.local)
        .map((a: any) => `${a.local}/${a.prefixlen}`),
      adminUp: flags.includes("UP"),
      operUp: oper === "UP" || (oper === "UNKNOWN" && flags.includes("LOWER_UP")),
      mtu: num(i.mtu),
    });
  }
  return out;
}

/** VyOS `show interfaces`. Columns vary by release; 1.4 adds MAC, VRF and
 *  MTU between the address and S/L:
 *
 *  Interface    IP Address         MAC                VRF        MTU  S/L    Description
 *  -----------  -----------------  -----------------  -------  -----  -----  -----------
 *  eth0         172.16.1.2/30      0c:e9:7b:6c:00:00  default   1500  u/u    to-R2
 *  eth1         -                  0c:e9:7b:6c:00:01  default   1500  A/D
 *  lo           127.0.0.1/8        00:00:00:00:00:00  default  65536  u/u
 *               ::1/128
 */
export function parseVyosInterfaces(output: string): IfaceFact[] | null {
  const lines = output.split(/\r?\n/);
  const header = lines.findIndex((l) => /^Interface\s+IP Address\b.*\bS\/L\b/.test(l));
  if (header < 0) return null;
  const hasMtu = /\bMTU\b/.test(lines[header]);
  const cidr = /^\d+\.\d+\.\d+\.\d+\/\d+$/;
  const out: IfaceFact[] = [];
  let cur: IfaceFact | null = null;
  for (const line of lines.slice(header + 1)) {
    if (/^-+\s/.test(line) || !line.trim()) continue;
    const tokens = line.trim().split(/\s+/);
    if (/^\s/.test(line)) {
      // Continuation: another address of the interface above.
      if (cur && cidr.test(tokens[0])) cur.addrs.push(tokens[0]);
      continue;
    }
    const sl = tokens.findIndex((t) => /^[uAD]\/[uD]$/.test(t));
    if (sl < 0) continue;
    const [s, l] = tokens[sl].split("/");
    const mtu = hasMtu ? Number(tokens[sl - 1]) : NaN;
    cur = {
      name: tokens[0],
      addrs: cidr.test(tokens[1]) ? [tokens[1]] : [],
      adminUp: s !== "A",
      operUp: s === "u" && l === "u",
      mtu: Number.isFinite(mtu) && mtu > 0 ? mtu : null,
      description: tokens.slice(sl + 1).join(" ") || undefined,
    };
    out.push(cur);
  }
  return out;
}

// ---------------------------------------------------------------- OSPF process

interface OspfProcess {
  routerId: string | null;
  isAsbr: boolean;
  areaTypes: Record<string, AreaType>;
}

function areaTypeFromObj(a: Record<string, any>): AreaType {
  const keys = Object.entries(a).filter(([, v]) => v === true || (typeof v === "string" && v));
  if (keys.some(([k]) => /nssa/i.test(k))) return "nssa";
  if (keys.some(([k]) => /stub/i.test(k))) return "stub";
  return "normal";
}

/** `show ip ospf json`. "not-running" when the process doesn't exist. */
export function parseOspfJson(output: string): OspfProcess | "not-running" | null {
  if (ospfNotRunning(output)) return "not-running";
  const data = asJson(output);
  if (!isObj(data)) return null;
  if (Object.keys(data).length === 0) return "not-running";
  const areaTypes: Record<string, AreaType> = {};
  if (isObj(data.areas)) {
    for (const [id, a] of Object.entries(data.areas)) {
      const area = normalizeArea(id);
      if (area && isObj(a)) areaTypes[area] = areaTypeFromObj(a);
    }
  }
  return {
    routerId: typeof data.routerId === "string" ? data.routerId : null,
    isAsbr: typeof data.asbrRouter === "string" || data.asbrRouter === true,
    areaTypes,
  };
}

/** `show ip ospf` (FRR text). */
export function parseOspfText(output: string): OspfProcess | "not-running" | null {
  if (ospfNotRunning(output)) return "not-running";
  const rid = output.match(/Router ID:?\s+(\d+\.\d+\.\d+\.\d+)/i);
  if (!rid) return null;
  const areaTypes: Record<string, AreaType> = {};
  for (const m of output.matchAll(/Area ID:\s*(\d+\.\d+\.\d+\.\d+)(?:\s*\(([^)]*)\))?/gi)) {
    const t = (m[2] ?? "").toLowerCase();
    areaTypes[m[1]] = t.includes("nssa") ? "nssa" : t.includes("stub") ? "stub" : "normal";
  }
  return {
    routerId: rid[1],
    isAsbr: /is an ASBR/i.test(output),
    areaTypes,
  };
}

// ---------------------------------------------------------------- OSPF interfaces

/** `show ip ospf interface json`. FRR 8+ nests under "interfaces"; older
 *  releases put interfaces at the top level. Newer ones may nest per-address
 *  data under "interfaceIp". */
export function parseOspfIfacesJson(output: string): OspfIfaceFact[] | "not-running" | null {
  if (ospfNotRunning(output)) return "not-running";
  const data = asJson(output);
  if (!isObj(data)) return null;
  const table = isObj(data.interfaces) ? data.interfaces : data;
  const out: OspfIfaceFact[] = [];
  for (const [name, raw] of Object.entries(table)) {
    if (!isObj(raw)) continue;
    let i: Record<string, any> = raw;
    if (isObj(raw.interfaceIp)) {
      const first = Object.values(raw.interfaceIp).find(isObj);
      if (first) i = { ...raw, ...first };
    }
    if (i.ospfEnabled === false) continue;
    const area = normalizeArea(i.area);
    if (!area) continue;
    out.push({
      name,
      area,
      ip:
        typeof i.ipAddress === "string"
          ? `${i.ipAddress}${typeof i.ipAddressPrefixlen === "number" ? `/${i.ipAddressPrefixlen}` : ""}`
          : null,
      cost: num(i.cost),
      state: typeof i.state === "string" ? i.state : null,
      passive: i.timerPassiveIface === true || i.passive === true,
      mtu: num(i.mtuBytes),
      networkType: typeof i.networkType === "string" ? i.networkType : null,
    });
  }
  return out;
}

/** `show ip ospf interface` (FRR text), one block per interface:
 *
 *  eth1 is up
 *    ifindex 3, MTU 1500 bytes, BW 1000 Mbit <UP,BROADCAST,RUNNING,MULTICAST>
 *    Internet Address 10.0.12.1/30, Broadcast 10.0.12.3, Area 0.0.0.0
 *    Router ID 1.1.1.1, Network Type BROADCAST, Cost: 10
 *    Transmit Delay is 1 sec, State DR, Priority 1
 *    No Hellos (Passive interface)
 */
export function parseOspfIfacesText(output: string): OspfIfaceFact[] | "not-running" | null {
  if (ospfNotRunning(output)) return "not-running";
  const blocks = output.split(/\r?\n(?=\S+ is (?:up|down|administratively down))/);
  if (!/\S+ is (?:up|down|administratively down)/.test(output)) return null;
  const out: OspfIfaceFact[] = [];
  for (const b of blocks) {
    const head = b.match(/^\s*(\S+) is (?:up|down|administratively down)/);
    if (!head) continue;
    if (/OSPF not enabled/i.test(b)) continue;
    const areaM = b.match(/Area\s+(\d+\.\d+\.\d+\.\d+|\d+)/);
    const area = areaM ? normalizeArea(areaM[1]) : null;
    if (!area) continue;
    out.push({
      name: head[1],
      area,
      ip: b.match(/Internet Address\s+(\d+\.\d+\.\d+\.\d+\/\d+)/)?.[1] ?? null,
      // A loopback's cost is 0, which is a cost, not a missing one.
      cost: num(Number(b.match(/Cost:\s*(\d+)/)?.[1] ?? NaN)),
      state: b.match(/State\s+([\w-]+)/)?.[1] ?? null,
      passive: /Passive interface/i.test(b),
      mtu: Number(b.match(/MTU\s+(\d+)\s+bytes/)?.[1] ?? NaN) || null,
      networkType: b.match(/Network Type\s+([\w-]+)/)?.[1] ?? null,
    });
  }
  return out;
}

// ---------------------------------------------------------------- OSPF neighbors

function ifaceFromFrr(s: unknown): string | null {
  return typeof s === "string" && s ? s.split(":")[0] : null;
}

/** `show ip ospf neighbor json`. FRR 8+: {"neighbors": {rid: [..]}}; older:
 *  {rid: [..]} or {rid: {..}}. */
export function parseOspfNeighborsJson(output: string): OspfNeighborFact[] | "not-running" | null {
  if (ospfNotRunning(output)) return "not-running";
  const data = asJson(output);
  if (!isObj(data)) return null;
  const table = isObj(data.neighbors) ? data.neighbors : data;
  const out: OspfNeighborFact[] = [];
  for (const [rid, v] of Object.entries(table)) {
    if (!DOTTED.test(rid)) continue;
    for (const n of Array.isArray(v) ? v : [v]) {
      if (!isObj(n)) continue;
      const st = n.nbrState ?? n.state ?? n.converged;
      out.push({
        routerId: rid,
        state: typeof st === "string" ? adjacencyState(st) : "Unknown",
        // FRR names the neighbor's address "ifaceAddress" (older: "address").
        address: typeof n.ifaceAddress === "string" ? n.ifaceAddress : typeof n.address === "string" ? n.address : null,
        iface: ifaceFromFrr(n.ifaceName),
      });
    }
  }
  return out;
}

/** `show ip ospf neighbor` (FRR text):
 *
 *  Neighbor ID     Pri State           Up Time         Dead Time Address         Interface                        RXmtL RqstL DBsmL
 *  2.2.2.2           1 Full/DR         1h02m03s          38.123s 10.0.12.2       eth1:10.0.12.1                       0     0     0
 */
export function parseOspfNeighborsText(output: string): OspfNeighborFact[] | "not-running" | null {
  if (ospfNotRunning(output)) return "not-running";
  if (!/Neighbor ID\s+Pri\s+State/.test(output)) return null;
  const out: OspfNeighborFact[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(
      /^\s*(\d+\.\d+\.\d+\.\d+)\s+\d+\s+(\S+)\s+.*?\s(\d+\.\d+\.\d+\.\d+)\s+(\S+?)(?::\d+\.\d+\.\d+\.\d+)?\s+\d+\s+\d+\s+\d+\s*$/,
    );
    if (!m) continue;
    out.push({ routerId: m[1], state: adjacencyState(m[2]), address: m[3], iface: m[4] });
  }
  return out;
}

// ---------------------------------------------------------------- assemble

/** Mask keys and passwords in config output (`md5-key 'x'`, `password 'x'`,
 *  `encrypted-password ...`) so they aren't stored in the snapshot or the
 *  operation history, or shown in the State panel. */
export function redactSecrets(output: string): string {
  return output.replace(
    /\b((?:md5-key|plaintext-password|encrypted-password|password|pre-shared-secret|secret|key))\s+('[^']*'|"[^"]*"|\S+)/gi,
    (_m, k: string) => `${k} '****'`,
  );
}

/** Build DeviceFacts from a VyOS batch's outputs (keyed by command). */
export function parseVyos(raw: RawOutput[]): DeviceFacts {
  const byCmd = new Map<string, string>();
  for (const r of raw) if (!byCmd.has(r.command)) byCmd.set(r.command, r.output);
  const out = (cmd: string) => byCmd.get(cmd) ?? "";
  const notes: string[] = [];

  const interfaces =
    parseIpJson(out(VYOS_COMMANDS.ifacesJson)) ?? parseVyosInterfaces(out(VYOS_COMMANDS.ifacesText));
  if (!interfaces) notes.push("Couldn't read the interface list.");

  const proc = pick(parseOspfJson(out(VYOS_COMMANDS.ospfJson)), () => parseOspfText(out(VYOS_COMMANDS.ospfText)));
  const ifaces = pick(parseOspfIfacesJson(out(VYOS_COMMANDS.ospfIfJson)), () =>
    parseOspfIfacesText(out(VYOS_COMMANDS.ospfIfText)),
  );
  const nbrs = pick(parseOspfNeighborsJson(out(VYOS_COMMANDS.ospfNbrJson)), () =>
    parseOspfNeighborsText(out(VYOS_COMMANDS.ospfNbrText)),
  );

  let ospf: OspfFact | null = null;
  // An empty JSON table doesn't prove OSPF runs; a process summary or at
  // least one OSPF interface does.
  const anyRunning =
    (proc !== null && proc !== "not-running") || (Array.isArray(ifaces) && ifaces.length > 0);
  if (anyRunning) {
    if (proc === null) notes.push("Couldn't read the OSPF process summary.");
    if (ifaces === null) notes.push("Couldn't read OSPF interfaces.");
    if (nbrs === null) notes.push("Couldn't read OSPF neighbors.");
    const p = proc && proc !== "not-running" ? proc : null;
    const ifs = Array.isArray(ifaces) ? ifaces : [];
    ospf = {
      routerId: p?.routerId ?? null,
      isAsbr: p?.isAsbr ?? false,
      areaTypes: p?.areaTypes ?? {},
      interfaces: ifs,
      neighbors: Array.isArray(nbrs) ? nbrs : [],
    };
    // Fill MTU gaps from OSPF's view of the interface (the text interface
    // list doesn't carry MTU).
    const ifaceByName = interfaces ? new Map(interfaces.map((x) => [x.name, x])) : null;
    for (const oi of ifs) {
      const i = ifaceByName?.get(oi.name);
      if (i && i.mtu === null && oi.mtu !== null) i.mtu = oi.mtu;
    }
  } else if (proc === null && ifaces === null && nbrs === null) {
    notes.push("Couldn't read any OSPF state.");
  }

  return { interfaces: interfaces ?? [], ospf, raw, notes };
}

/** Prefer the JSON result, lazily parsing text fallback only if needed;
 *  "not-running" only wins when neither parsed to real data. */
function pick<T>(
  json: T | "not-running" | null,
  parseText: () => T | "not-running" | null,
): T | "not-running" | null {
  if (json !== null && json !== "not-running") return json;
  const text = parseText();
  if (text !== null && text !== "not-running") return text;
  if (json === "not-running" || text === "not-running") return "not-running";
  return null;
}

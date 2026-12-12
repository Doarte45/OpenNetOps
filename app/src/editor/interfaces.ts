/**
 * Vendor-aware interface naming.
 *
 * When a link is dropped onto a device we need a default name for the port,
 * because different OSes use very different conventions
 * (cisco "GigabitEthernet0/0" vs. vyos "eth0" vs. juniper "ge-0/0/0"...).
 * The user can always override the name in the EdgeInspector — this just
 * picks a sensible starting point so they don't have to type from scratch.
 */

export interface InterfaceConvention {
  /** Build the Nth interface name (zero-indexed). */
  nameAt(index: number): string;
  /** Parse an existing interface name back to its index, or null. */
  parseIndex(name: string): number | null;
}

const cisco: InterfaceConvention = {
  nameAt: (i) => `GigabitEthernet0/${i}`,
  parseIndex: (n) => {
    const m = /^(Gi(gabitEthernet)?|Fa(stEthernet)?|Et(hernet)?)0\/(\d+)$/i.exec(n);
    return m ? Number(m[5]) : null;
  },
};

const cisco_nxos: InterfaceConvention = {
  nameAt: (i) => `Ethernet1/${i + 1}`,
  parseIndex: (n) => {
    const m = /^Eth(ernet)?\d+\/(\d+)$/i.exec(n);
    return m ? Number(m[2]) - 1 : null;
  },
};

const arista: InterfaceConvention = {
  nameAt: (i) => `Ethernet${i + 1}`,
  parseIndex: (n) => {
    const m = /^Et(hernet)?(\d+)$/i.exec(n);
    return m ? Number(m[2]) - 1 : null;
  },
};

const juniper: InterfaceConvention = {
  nameAt: (i) => `ge-0/0/${i}`,
  parseIndex: (n) => {
    const m = /^(ge|xe|et)-0\/0\/(\d+)$/i.exec(n);
    return m ? Number(m[2]) : null;
  },
};

const linuxlike: InterfaceConvention = {
  nameAt: (i) => `eth${i}`,
  parseIndex: (n) => {
    const m = /^eth(\d+)$/i.exec(n);
    return m ? Number(m[1]) : null;
  },
};

const mikrotik: InterfaceConvention = {
  nameAt: (i) => `ether${i + 1}`,
  parseIndex: (n) => {
    const m = /^ether(\d+)$/i.exec(n);
    return m ? Number(m[1]) - 1 : null;
  },
};

const huawei: InterfaceConvention = {
  nameAt: (i) => `GigabitEthernet0/0/${i}`,
  parseIndex: (n) => {
    const m = /^GigabitEthernet\d+\/\d+\/(\d+)$/i.exec(n);
    return m ? Number(m[1]) : null;
  },
};

const CONVENTIONS: Record<string, InterfaceConvention> = {
  cisco_ios: cisco,
  cisco_xe: cisco,
  cisco_xr: cisco,
  cisco_asa: cisco,
  cisco_nxos: cisco_nxos,
  arista_eos: arista,
  juniper_junos: juniper,
  huawei_vrp: huawei,
  mikrotik_routeros: mikrotik,
  vyos: linuxlike,
  linux: linuxlike,
  vpcs: linuxlike,
};

/** A simulated Cisco router is a 7200 with the lab template's six ports
 *  (see backend/opennetops_backend/sim/ios_config.py PORTS). */
export const CISCO_7200_PORTS = [
  "FastEthernet0/0",
  "FastEthernet1/0",
  "FastEthernet1/1",
  "FastEthernet2/0",
  "FastEthernet2/1",
  "GigabitEthernet3/0",
];

const cisco7200: InterfaceConvention = {
  // Past the sixth port there is none: name one (FastEthernet6/0, 7/0, …)
  // the Simulator will warn about, still unique per link.
  nameAt: (i) => CISCO_7200_PORTS[i] ?? `FastEthernet${i}/0`,
  parseIndex: (n) => {
    const m = /^(Fa(?:stEthernet)?|Gi(?:gabitEthernet)?)\s*(\d+)\/(\d+)$/i.exec(n.trim());
    if (!m) return null;
    const fast = m[1].toLowerCase().startsWith("fa");
    const i = CISCO_7200_PORTS.indexOf(`${fast ? "FastEthernet" : "GigabitEthernet"}${m[2]}/${m[3]}`);
    if (i >= 0) return i;
    const slot = Number(m[2]);
    return fast && m[3] === "0" && slot >= CISCO_7200_PORTS.length ? slot : null;
  },
};

export function conventionFor(vendor: string, simulated = false): InterfaceConvention {
  if (simulated && vendor === "cisco_ios") return cisco7200;
  return CONVENTIONS[vendor] ?? linuxlike;
}

/**
 * Pick the lowest unused interface index for `vendor` given a list of names
 * already assigned to the device.
 */
export function nextInterfaceName(vendor: string, taken: string[], simulated = false): string {
  const conv = conventionFor(vendor, simulated);
  const used = new Set(
    taken.map((n) => conv.parseIndex(n)).filter((i): i is number => i !== null),
  );
  let i = 0;
  while (used.has(i)) i++;
  return conv.nameAt(i);
}

/**
 * Best-effort split of an interface name into a static prefix + a numeric
 * suffix the user can edit independently. The split point is the LAST run of
 * digits in the string, so e.g.
 *   "GigabitEthernet0/0" -> { prefix: "GigabitEthernet0/", number: 0 }
 *   "ge-0/0/3"           -> { prefix: "ge-0/0/", number: 3 }
 *   "Ethernet1/24"       -> { prefix: "Ethernet1/", number: 24 }
 *   "eth5"               -> { prefix: "eth", number: 5 }
 *
 * Returns null if no trailing number was found — in that case the EdgeInspector
 * falls back to a single free-text input.
 */
export function parseInterfaceName(name: string): { prefix: string; number: number } | null {
  const m = /^(.*?)(\d+)$/.exec(name);
  if (!m) return null;
  return { prefix: m[1], number: Number(m[2]) };
}

type PortOwner = { vendor?: string; simulated?: boolean } | undefined;

/**
 * Re-derive an interface name when a node's naming convention changes (its
 * vendor, or whether a Cisco router is simulated). Only rewrites the name if
 * it parses cleanly with the OLD convention (i.e. looks auto-generated) —
 * names the user customized are left alone.
 */
export function rederiveInterfaceName(before: PortOwner, after: PortOwner, currentName: string): string {
  const oldConv = conventionFor(before?.vendor ?? "", !!before?.simulated);
  const newConv = conventionFor(after?.vendor ?? "", !!after?.simulated);
  if (oldConv === newConv) return currentName;
  const idx = oldConv.parseIndex(currentName);
  if (idx === null) return currentName; // looks custom — don't touch
  return newConv.nameAt(idx);
}

/** The next free port on a Device, by its OS and whether it is simulated. */
export function nextPort(netops: PortOwner, taken: string[]): string {
  return nextInterfaceName(netops?.vendor ?? "", taken, !!netops?.simulated);
}

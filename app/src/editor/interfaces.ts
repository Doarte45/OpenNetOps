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

export function conventionFor(vendor: string): InterfaceConvention {
  return CONVENTIONS[vendor] ?? linuxlike;
}

/**
 * Pick the lowest unused interface index for `vendor` given a list of names
 * already assigned to the device.
 */
export function nextInterfaceName(vendor: string, taken: string[]): string {
  const conv = conventionFor(vendor);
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

/**
 * Re-derive an interface name when a node's vendor changes. Only rewrites the
 * name if it parses cleanly with the OLD vendor's convention (i.e. looks
 * auto-generated) — names the user customized are left alone.
 */
export function rederiveInterfaceName(
  oldVendor: string,
  newVendor: string,
  currentName: string,
): string {
  if (oldVendor === newVendor) return currentName;
  const oldConv = conventionFor(oldVendor);
  const idx = oldConv.parseIndex(currentName);
  if (idx === null) return currentName; // looks custom — don't touch
  return conventionFor(newVendor).nameAt(idx);
}

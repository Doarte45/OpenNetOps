/** OSPF area ids and interface names as every vendor's parser reports them. */

export const DOTTED = /\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/;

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

/** Cisco's short interface prefixes, longest first so "Gi" doesn't eat "GigabitEthernet". */
const CISCO_PREFIXES: [RegExp, string][] = [
  [/^(?:fa|fastethernet)(?=\d)/, "fastethernet"],
  [/^(?:gi|gigabitethernet)(?=\d)/, "gigabitethernet"],
  [/^(?:te|tengigabitethernet)(?=\d)/, "tengigabitethernet"],
  [/^(?:et|eth|ethernet)(?=\d+\/)/, "ethernet"],
  [/^(?:lo|loopback)(?=\d)/, "loopback"],
  [/^(?:se|serial)(?=\d)/, "serial"],
  [/^(?:tu|tunnel)(?=\d)/, "tunnel"],
  [/^(?:po|port-channel)(?=\d)/, "port-channel"],
  [/^(?:vl|vlan)(?=\d)/, "vlan"],
];

/** The key two names of one interface share: case and spaces ignored, and
 *  Cisco's abbreviations expanded ("Fa0/0" and "FastEthernet 0/0" are the
 *  same port). Other vendors' names ("eth0", "ge-0/0/0") pass through. */
export function ifaceKey(name: string | null | undefined): string {
  const s = (name ?? "").replace(/\s+/g, "").toLowerCase();
  for (const [re, full] of CISCO_PREFIXES) if (re.test(s)) return s.replace(re, full);
  return s;
}

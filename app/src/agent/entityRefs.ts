// Clickable references to things on the canvas. The agent writes them as
// markdown links with an `onops://` target (see SYSTEM_PROMPT); the chat
// renders those as chips that select the thing and open it in the Inspector.
//
// References carry names, not ids — the agent never sees ids — so they are
// resolved against the live topology at render/click time. A device that was
// renamed or deleted since the message was written simply resolves to null.

import type { OnopsLink, OnopsNode, SelectionItem } from "../editor/topologyStore";

export type EntityRef =
  | { kind: "device"; name: string }
  | { kind: "link"; a: string; b: string }
  | { kind: "interface"; device: string; iface: string }
  | { kind: "ip"; ip: string };

export const ENTITY_SCHEME = "onops://";

export function isEntityHref(href: string | undefined): href is string {
  return !!href && href.toLowerCase().startsWith(ENTITY_SCHEME);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Parse `onops://device/r1`, `onops://link/r1/r2`,
 *  `onops://interface/r1/Gi0/1` or `onops://ip/10.0.0.1`. Interface names
 *  keep their slashes: everything after the device segment is the name. */
export function parseEntityHref(href: string | undefined): EntityRef | null {
  if (!isEntityHref(href)) return null;
  const parts = href.slice(ENTITY_SCHEME.length).split("/").map(decode);
  const [kind, ...rest] = parts;
  switch (kind?.toLowerCase()) {
    case "device":
      return rest[0] ? { kind: "device", name: rest.join("/") } : null;
    case "link":
      return rest.length === 2 && rest[0] && rest[1]
        ? { kind: "link", a: rest[0], b: rest[1] }
        : null;
    case "interface":
      return rest.length >= 2 && rest[0] && rest[1]
        ? { kind: "interface", device: rest[0], iface: rest.slice(1).join("/") }
        : null;
    case "ip":
      return rest[0] ? { kind: "ip", ip: rest[0] } : null;
    default:
      return null;
  }
}

export interface ResolvedEntity {
  /** What to select — the Inspector opens whatever is selected. */
  selection: SelectionItem[];
  /** Nodes to bring into view on the canvas. */
  focus: string[];
}

/** Device nodes only: annotations (shapes, text) can share a name. Exact
 *  match first, then case-insensitive, like the agent tools' lookup. */
function findDevice(nodes: OnopsNode[], name: string): OnopsNode | undefined {
  const devices = nodes.filter((n) => !n.shape);
  const lower = name.toLowerCase();
  return (
    devices.find((n) => n.name === name) ??
    devices.find((n) => n.name.toLowerCase() === lower)
  );
}

/** `Gi0/1` matches `GigabitEthernet0/1`: same numbering, and the written
 *  prefix abbreviates the real one. Case-insensitive throughout. */
export function interfaceMatches(actual: string | undefined, written: string): boolean {
  if (!actual) return false;
  const a = actual.toLowerCase().replace(/\s+/g, "");
  const w = written.toLowerCase().replace(/\s+/g, "");
  if (a === w) return true;
  const split = (s: string) => {
    const m = /^([a-z-]*?)(\d.*)$/.exec(s);
    return m ? { prefix: m[1], rest: m[2] } : null;
  };
  const sa = split(a);
  const sw = split(w);
  return !!sa && !!sw && sw.prefix.length > 0 && sa.rest === sw.rest && sa.prefix.startsWith(sw.prefix);
}

export function resolveEntity(
  ref: EntityRef,
  nodes: OnopsNode[],
  links: OnopsLink[],
): ResolvedEntity | null {
  const device = (id: string): ResolvedEntity => ({
    selection: [{ kind: "node", id }],
    focus: [id],
  });
  const edge = (l: OnopsLink): ResolvedEntity => ({
    selection: [{ kind: "edge", id: l.id }],
    focus: [l.source, l.target],
  });

  switch (ref.kind) {
    case "device": {
      const n = findDevice(nodes, ref.name);
      return n ? device(n.id) : null;
    }
    case "ip": {
      const ip = ref.ip.split("/")[0];
      const n = nodes.find((x) => x.netops?.mgmt_ip === ip);
      return n ? device(n.id) : null;
    }
    case "link": {
      const a = findDevice(nodes, ref.a);
      const b = findDevice(nodes, ref.b);
      if (!a || !b) return null;
      const l = links.find(
        (x) =>
          (x.source === a.id && x.target === b.id) ||
          (x.source === b.id && x.target === a.id),
      );
      return l ? edge(l) : null;
    }
    case "interface": {
      const n = findDevice(nodes, ref.device);
      if (!n) return null;
      const l = links.find(
        (x) =>
          (x.source === n.id && interfaceMatches(x.source_interface, ref.iface)) ||
          (x.target === n.id && interfaceMatches(x.target_interface, ref.iface)),
      );
      // Interfaces only exist on links; an unwired one still belongs to the
      // device, so open that rather than reporting it missing.
      return l ? edge(l) : device(n.id);
    }
  }
}

export function describeEntity(ref: EntityRef): string {
  switch (ref.kind) {
    case "device":
      return ref.name;
    case "link":
      return `the ${ref.a} ↔ ${ref.b} link`;
    case "interface":
      return `${ref.device} ${ref.iface}`;
    case "ip":
      return ref.ip;
  }
}

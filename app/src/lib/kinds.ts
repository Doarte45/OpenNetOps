/**
 * The Kind registry: everything the app knows about each Kind, in one table.
 *
 * A Kind is what a Node is on the Topology (its icon and role), chosen
 * separately from its Vendor. Every rule that depends on the Kind (the
 * palette, the Device a new node becomes, End hosts, unmanaged nodes, the
 * Simulator's bridges, GNS3 templates, old files) reads it from here, so a
 * new Kind is one entry. Icons live in editor/symbols.ts, keyed by Kind.
 *
 * The backend keeps the few facts it needs in its own lists; kinds.test.ts
 * fails if they drift from this table.
 */

import type { Gns3Template } from "./sidecar";

/** Palette sections, in display order. */
export const PALETTE_GROUPS = ["Routing & switching", "Security", "Endpoints & external"] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];

export interface KindInfo {
  /** Short id stored in the Topology. */
  kind: string;
  /** Human label in the palette. */
  label: string;
  /** One line under the label in the palette. */
  description: string;
  /** Palette section. null: load-only, read from saved files and GNS3
   *  projects but never placed new (not in the palette; the agent can't
   *  create one). */
  group: PaletteGroup | null;
  /** The legacy GNS3 `node_type` a new node of this Kind gets. */
  nodeType: string;
  /** Other saved `node_type`s that mean this Kind in a file that predates
   *  stored Kinds. */
  legacyNodeTypes?: string[];
  /** The Vendor a freshly dropped node gets; null: an unmanaged Node. */
  defaultVendor: string | null;
  /** Whether that default Device is a Simulated device. */
  simulated?: boolean;
  /** Usually not a Device at all (like GNS3's built-ins): without a Vendor
   *  it is an unmanaged Node, not one waiting to be configured. */
  unmanaged?: boolean;
  /** Unmanaged, it joins everything linked to it into one network. Mirrors
   *  BRIDGE_KINDS in the backend's sim/__init__.py. */
  bridges?: boolean;
  /** Set for an End host Kind: the host OSes that suit it, offered first. */
  hostVendors?: string[];
  /** Whether a GNS3 template suits this Kind. */
  fitsTemplate: (t: Gns3Template) => boolean;
}

/** Every Node occupies the same square on the canvas, whatever its icon
 *  size, so names share a baseline and links meet the icon's centre. */
export const DEVICE_BOX = 64;

const category = (c: string) => (t: Gns3Template) => t.category === c;
const templateType = (type: string) => (t: Gns3Template) => t.template_type === type;
const isFirewall = (t: Gns3Template) => t.category === "firewall" || t.kind === "firewall" || t.kind === "asa";
// GNS3 files Cloud and NAT under "guest" too.
const isGuest = (t: Gns3Template) =>
  t.category === "guest" && t.template_type !== "cloud" && t.template_type !== "nat";

export const KINDS: KindInfo[] = [
  {
    kind: "router",
    label: "Router",
    description: "Layer 3 routing",
    group: "Routing & switching",
    nodeType: "router",
    defaultVendor: "vyos",
    simulated: true,
    fitsTemplate: category("router"),
  },
  {
    kind: "switch",
    label: "Switch",
    description: "Layer 2 switching",
    group: "Routing & switching",
    nodeType: "ethernet_switch",
    defaultVendor: null,
    unmanaged: true,
    bridges: true,
    fitsTemplate: category("switch"),
  },
  {
    kind: "multilayer_switch",
    label: "L3 Switch",
    description: "Switching + routing",
    group: "Routing & switching",
    nodeType: "multilayer_switch",
    defaultVendor: "vyos",
    simulated: true,
    fitsTemplate: category("switch"),
  },
  {
    kind: "firewall",
    label: "Firewall",
    description: "Stateful filtering",
    group: "Security",
    nodeType: "firewall",
    defaultVendor: "vyos",
    simulated: true,
    fitsTemplate: isFirewall,
  },
  {
    kind: "asa",
    label: "ASA",
    description: "Cisco ASA appliance",
    group: "Security",
    nodeType: "firewall",
    defaultVendor: "cisco_asa",
    fitsTemplate: isFirewall,
  },
  {
    // Load-only: GNS3's internet uplink, not a NAT appliance. It only means
    // something in a GNS3 project, so it comes in only with one.
    kind: "nat",
    label: "NAT",
    description: "Address translation",
    group: null,
    nodeType: "nat",
    defaultVendor: null,
    unmanaged: true,
    fitsTemplate: templateType("nat"),
  },
  {
    kind: "computer",
    label: "Computer",
    description: "End host: Linux, Windows or VPCS",
    group: "Endpoints & external",
    nodeType: "vpcs",
    defaultVendor: "vpcs",
    simulated: true,
    hostVendors: ["linux", "windows", "vpcs"],
    fitsTemplate: isGuest,
  },
  {
    kind: "server",
    label: "Server",
    description: "Server: Linux or Windows",
    group: "Endpoints & external",
    nodeType: "server",
    defaultVendor: "linux",
    // VPCS is a test PC, not a server.
    hostVendors: ["linux", "windows"],
    fitsTemplate: isGuest,
  },
  {
    kind: "laptop",
    label: "Laptop",
    description: "End host: Linux, Windows or VPCS",
    group: "Endpoints & external",
    nodeType: "laptop",
    defaultVendor: "vpcs",
    simulated: true,
    hostVendors: ["linux", "windows", "vpcs"],
    fitsTemplate: isGuest,
  },
  // Phones, printers and IoT devices rarely run an OS this app can operate:
  // no host OS is offered first, so one is a drawn End host until the user
  // picks an OS for it.
  {
    kind: "ip_phone",
    label: "IP Phone",
    description: "End host, usually unmanaged",
    group: "Endpoints & external",
    nodeType: "ip_phone",
    defaultVendor: null,
    unmanaged: true,
    hostVendors: [],
    fitsTemplate: isGuest,
  },
  {
    kind: "printer",
    label: "Printer",
    description: "End host, usually unmanaged",
    group: "Endpoints & external",
    nodeType: "printer",
    defaultVendor: null,
    unmanaged: true,
    hostVendors: [],
    fitsTemplate: isGuest,
  },
  {
    kind: "iot",
    label: "IoT Device",
    description: "Sensor, camera or controller",
    group: "Endpoints & external",
    nodeType: "iot",
    defaultVendor: null,
    unmanaged: true,
    hostVendors: [],
    fitsTemplate: isGuest,
  },
  {
    kind: "cloud",
    label: "Cloud",
    description: "External network",
    group: "Endpoints & external",
    nodeType: "cloud",
    defaultVendor: null,
    unmanaged: true,
    fitsTemplate: templateType("cloud"),
  },
  {
    // Load-only: an Unmanaged switch does everything a hub does here. It
    // stays so saved files and GNS3 projects keep their hubs, and a GNS3
    // `ethernet_hub` isn't turned into a switch behind the user's back.
    kind: "hub",
    label: "Hub",
    description: "Shared Ethernet segment",
    group: null,
    nodeType: "hub",
    legacyNodeTypes: ["ethernet_hub"],
    defaultVendor: null,
    unmanaged: true,
    bridges: true,
    fitsTemplate: templateType("ethernet_hub"),
  },
];

const BY_KIND = new Map(KINDS.map((k) => [k.kind, k]));

export function kindInfo(kind: string): KindInfo | undefined {
  return BY_KIND.get(kind);
}

/** The Kinds the user (or the agent) can add to a Topology. */
export const PLACEABLE_KINDS: KindInfo[] = KINDS.filter((k) => k.group !== null);

/** Whether a Node of this Kind is usually not a Device, so having no Vendor
 *  makes it an unmanaged Node rather than an unconfigured Device. */
export function isUnmanagedKind(kind: string): boolean {
  return !!kindInfo(kind)?.unmanaged;
}

/** Whether this Kind stands for an End host. An empty `hostVendors` (an
 *  IP phone, printer or IoT device) still means one: no host OS is offered
 *  first, but it is an End host all the same. */
export function isHostKind(kind: string): boolean {
  return !!kindInfo(kind)?.hostVendors;
}

/** Whether a GNS3 template suits a Kind. */
export function templateFitsKind(t: Gns3Template, kind: string): boolean {
  return !!kindInfo(kind)?.fitsTemplate(t);
}

/** Templates for a Kind, best first: ones whose own kind matches exactly
 *  (VPCS for a VPCS, not Alpine), then the other fits, then (with `all`)
 *  everything else. */
export function templatesForKind(list: Gns3Template[], kind: string, all = false): Gns3Template[] {
  const fitting = list.filter((t) => templateFitsKind(t, kind));
  const ranked = [...fitting.filter((t) => t.kind === kind), ...fitting.filter((t) => t.kind !== kind)];
  return all ? [...ranked, ...list.filter((t) => !templateFitsKind(t, kind))] : ranked;
}

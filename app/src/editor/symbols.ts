/**
 * Catalog of network device kinds: their icons, and which ones the user can
 * drop onto the canvas.
 *
 * The SVG assets are original in-repo duotone icons (see
 * `src/assets/symbols/`), so there are no third-party licensing strings.
 * Each entry maps a short identifier to its symbol, the default `node_type`,
 * and the Device a freshly dropped node becomes: a Simulated device where the
 * Simulator can stand in, so a new lab works offline at once; nothing (an
 * unmanaged node) for switches, hubs, clouds and NAT, like GNS3's built-ins.
 *
 * A load-only kind (the hub) is never placed new, since an Unmanaged switch
 * does everything it does here. It stays so saved files and imported GNS3
 * projects keep their hubs, and a GNS3 `ethernet_hub` isn't turned into a
 * switch behind the user's back.
 */

import type { NetopsConfig } from "../types/netops";

import routerSvg from "../assets/symbols/router.svg";
import switchSvg from "../assets/symbols/ethernet_switch.svg";
import multilayerSvg from "../assets/symbols/multilayer_switch.svg";
import firewallSvg from "../assets/symbols/firewall.svg";
import asaSvg from "../assets/symbols/asa.svg";
import cloudSvg from "../assets/symbols/cloud.svg";
import natSvg from "../assets/symbols/nat.svg";
import computerSvg from "../assets/symbols/computer.svg";
import serverSvg from "../assets/symbols/server.svg";
import hubSvg from "../assets/symbols/hub.svg";

export interface SymbolKind {
  kind: string; // short id stored in the topology
  label: string; // human label in the palette
  nodeType: string; // mapped to the legacy GNS3 node_type field
  symbol: string; // resolved URL of the SVG
  /** null: not a Device (an unmanaged switch, hub, cloud or NAT). */
  defaultVendor: string | null;
  /** Whether the default Device is a Simulated device. */
  simulated?: boolean;
  /** Width/height in canvas pixels. */
  size: number;
  /** Only read from saved files and GNS3 projects: not in the palette, and
   *  the agent can't create one. */
  loadOnly?: boolean;
}

/** Every device occupies the same square on the canvas, whatever its icon
 *  size, so names share a baseline and links meet the icon's centre. */
export const DEVICE_BOX = 64;

export const SYMBOLS: SymbolKind[] = [
  {
    kind: "router",
    label: "Router",
    nodeType: "router",
    symbol: routerSvg,
    defaultVendor: "vyos",
    simulated: true,
    size: 60,
  },
  {
    kind: "switch",
    label: "Switch",
    nodeType: "ethernet_switch",
    symbol: switchSvg,
    defaultVendor: null,
    size: 54,
  },
  {
    kind: "multilayer_switch",
    label: "L3 Switch",
    nodeType: "multilayer_switch",
    symbol: multilayerSvg,
    defaultVendor: "vyos",
    simulated: true,
    size: 56,
  },
  {
    kind: "firewall",
    label: "Firewall",
    nodeType: "firewall",
    symbol: firewallSvg,
    defaultVendor: "vyos",
    simulated: true,
    size: 54,
  },
  {
    kind: "asa",
    label: "ASA",
    nodeType: "firewall",
    symbol: asaSvg,
    defaultVendor: "cisco_asa",
    size: 54,
  },
  {
    kind: "cloud",
    label: "Cloud",
    nodeType: "cloud",
    symbol: cloudSvg,
    defaultVendor: null,
    size: 56,
  },
  {
    kind: "nat",
    label: "NAT",
    nodeType: "nat",
    symbol: natSvg,
    defaultVendor: null,
    size: 52,
  },
  {
    kind: "computer",
    label: "Computer",
    nodeType: "vpcs",
    symbol: computerSvg,
    defaultVendor: "vpcs",
    simulated: true,
    size: 46,
  },
  {
    kind: "server",
    label: "Server",
    nodeType: "server",
    symbol: serverSvg,
    defaultVendor: "linux",
    size: 50,
  },
  {
    kind: "hub",
    label: "Hub",
    nodeType: "hub",
    symbol: hubSvg,
    defaultVendor: null,
    size: 48,
    loadOnly: true,
  },
];

/** The kinds the user (or the agent) can add to a Topology. */
export const PLACEABLE_SYMBOLS: SymbolKind[] = SYMBOLS.filter((s) => !s.loadOnly);

export function symbolByKind(kind: string): SymbolKind | undefined {
  return SYMBOLS.find((s) => s.kind === kind);
}

/** The netops block a freshly dropped node of this kind gets. */
export function defaultNetops(sym: SymbolKind | undefined): NetopsConfig | undefined {
  if (!sym?.defaultVendor) return undefined;
  return { vendor: sym.defaultVendor, mgmt_ip: "", ...(sym.simulated ? { simulated: true } : {}) };
}

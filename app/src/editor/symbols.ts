/**
 * Catalog of network device kinds: their icons, and which ones the user can
 * drop onto the canvas.
 *
 * The SVG assets are original in-repo duotone icons (see
 * `src/assets/symbols/`), so there are no third-party licensing strings. They
 * are drawn in dark-theme colors; LIGHT_COLORS recolors them for light.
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
import type { Theme } from "../types/theme";

import routerSvg from "../assets/symbols/router.svg?raw";
import switchSvg from "../assets/symbols/ethernet_switch.svg?raw";
import multilayerSvg from "../assets/symbols/multilayer_switch.svg?raw";
import firewallSvg from "../assets/symbols/firewall.svg?raw";
import asaSvg from "../assets/symbols/asa.svg?raw";
import cloudSvg from "../assets/symbols/cloud.svg?raw";
import natSvg from "../assets/symbols/nat.svg?raw";
import computerSvg from "../assets/symbols/computer.svg?raw";
import serverSvg from "../assets/symbols/server.svg?raw";
import hubSvg from "../assets/symbols/hub.svg?raw";

/** The icons are drawn in the dark theme's colors; the light theme swaps each
 *  one. Every color an icon uses must be a key here (symbols.test.ts checks). */
export const LIGHT_COLORS: Record<string, string> = {
  "#20212a": "#d2d4e2", // tile: a gray step off the canvas, not white on white
  "#4b4d62": "#9a9db3", // tile outline
  "#aeb5ff": "#3f48c8", // glyph: a shade deeper than --accent for the gray tile
};

const dataUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** One icon's URL per theme. */
function art(svg: string): Record<Theme, string> {
  const light = svg.replace(/#[0-9a-f]{6}/gi, (c) => LIGHT_COLORS[c.toLowerCase()] ?? c);
  return { dark: dataUrl(svg), light: dataUrl(light) };
}

export interface SymbolKind {
  kind: string; // short id stored in the topology
  label: string; // human label in the palette
  nodeType: string; // mapped to the legacy GNS3 node_type field
  symbol: Record<Theme, string>; // the icon's URL in each theme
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
    symbol: art(routerSvg),
    defaultVendor: "vyos",
    simulated: true,
    size: 60,
  },
  {
    kind: "switch",
    label: "Switch",
    nodeType: "ethernet_switch",
    symbol: art(switchSvg),
    defaultVendor: null,
    size: 54,
  },
  {
    kind: "multilayer_switch",
    label: "L3 Switch",
    nodeType: "multilayer_switch",
    symbol: art(multilayerSvg),
    defaultVendor: "vyos",
    simulated: true,
    size: 56,
  },
  {
    kind: "firewall",
    label: "Firewall",
    nodeType: "firewall",
    symbol: art(firewallSvg),
    defaultVendor: "vyos",
    simulated: true,
    size: 54,
  },
  {
    kind: "asa",
    label: "ASA",
    nodeType: "firewall",
    symbol: art(asaSvg),
    defaultVendor: "cisco_asa",
    size: 54,
  },
  {
    kind: "cloud",
    label: "Cloud",
    nodeType: "cloud",
    symbol: art(cloudSvg),
    defaultVendor: null,
    size: 56,
  },
  {
    kind: "nat",
    label: "NAT",
    nodeType: "nat",
    symbol: art(natSvg),
    defaultVendor: null,
    size: 52,
    // GNS3's internet uplink, not a NAT appliance: it only means something
    // in a GNS3 project, so it comes in only with one.
    loadOnly: true,
  },
  {
    kind: "computer",
    label: "Computer",
    nodeType: "vpcs",
    symbol: art(computerSvg),
    defaultVendor: "vpcs",
    simulated: true,
    size: 46,
  },
  {
    kind: "server",
    label: "Server",
    nodeType: "server",
    symbol: art(serverSvg),
    defaultVendor: "linux",
    size: 50,
  },
  {
    kind: "hub",
    label: "Hub",
    nodeType: "hub",
    symbol: art(hubSvg),
    defaultVendor: null,
    size: 48,
    loadOnly: true,
  },
];

/** The kinds the user (or the agent) can add to a Topology. */
export const PLACEABLE_SYMBOLS: SymbolKind[] = SYMBOLS.filter((s) => !s.loadOnly);

const SYMBOLS_BY_KIND = new Map(SYMBOLS.map((s) => [s.kind, s]));

export function symbolByKind(kind: string): SymbolKind | undefined {
  return SYMBOLS_BY_KIND.get(kind);
}

/** The netops block a freshly dropped node of this kind gets. */
export function defaultNetops(sym: SymbolKind | undefined): NetopsConfig | undefined {
  if (!sym?.defaultVendor) return undefined;
  return { vendor: sym.defaultVendor, mgmt_ip: "", ...(sym.simulated ? { simulated: true } : {}) };
}

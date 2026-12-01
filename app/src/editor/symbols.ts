/**
 * Catalog of network device kinds the user can drop onto the canvas.
 *
 * The SVG assets are original in-repo duotone icons (see
 * `src/assets/symbols/`), so there are no third-party licensing strings.
 * Each entry maps a short identifier to its symbol, the default `node_type`,
 * and the default vendor for the netops block — picked so a freshly dropped
 * node is usable with the fake simulator immediately.
 */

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
  defaultVendor: string;
  /** Width/height in canvas pixels. */
  size: number;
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
    defaultVendor: "fake",
    size: 60,
  },
  {
    kind: "switch",
    label: "Switch",
    nodeType: "ethernet_switch",
    symbol: switchSvg,
    defaultVendor: "fake",
    size: 54,
  },
  {
    kind: "multilayer_switch",
    label: "L3 Switch",
    nodeType: "multilayer_switch",
    symbol: multilayerSvg,
    defaultVendor: "fake",
    size: 56,
  },
  {
    kind: "firewall",
    label: "Firewall",
    nodeType: "firewall",
    symbol: firewallSvg,
    defaultVendor: "fake",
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
    defaultVendor: "fake",
    size: 56,
  },
  {
    kind: "nat",
    label: "NAT",
    nodeType: "nat",
    symbol: natSvg,
    defaultVendor: "fake",
    size: 52,
  },
  {
    kind: "computer",
    label: "Computer",
    nodeType: "vpcs",
    symbol: computerSvg,
    defaultVendor: "linux",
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
    defaultVendor: "fake",
    size: 48,
  },
];

export function symbolByKind(kind: string): SymbolKind | undefined {
  return SYMBOLS.find((s) => s.kind === kind);
}

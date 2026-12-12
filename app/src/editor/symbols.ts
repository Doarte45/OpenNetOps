/**
 * Each Kind's icon. What a Kind is and does lives in the Kind registry
 * (lib/kinds.ts); this adds how it is drawn.
 *
 * The SVG assets are original in-repo duotone icons (see
 * `src/assets/symbols/`), so there are no third-party licensing strings. They
 * are drawn in dark-theme colors; LIGHT_COLORS recolors them for light.
 */

import type { NetopsConfig } from "../types/netops";
import { KINDS, type KindInfo } from "../lib/kinds";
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
import laptopSvg from "../assets/symbols/laptop.svg?raw";
import ipPhoneSvg from "../assets/symbols/ip_phone.svg?raw";
import printerSvg from "../assets/symbols/printer.svg?raw";
import iotSvg from "../assets/symbols/iot.svg?raw";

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

export interface SymbolKind extends KindInfo {
  symbol: Record<Theme, string>; // the icon's URL in each theme
  /** Width/height in canvas pixels. */
  size: number;
}

/** Each Kind's icon and its size on the canvas. */
const ICONS: Record<string, { svg: string; size: number }> = {
  router: { svg: routerSvg, size: 60 },
  switch: { svg: switchSvg, size: 54 },
  multilayer_switch: { svg: multilayerSvg, size: 56 },
  firewall: { svg: firewallSvg, size: 54 },
  asa: { svg: asaSvg, size: 54 },
  nat: { svg: natSvg, size: 52 },
  computer: { svg: computerSvg, size: 46 },
  server: { svg: serverSvg, size: 50 },
  laptop: { svg: laptopSvg, size: 50 },
  ip_phone: { svg: ipPhoneSvg, size: 44 },
  printer: { svg: printerSvg, size: 48 },
  iot: { svg: iotSvg, size: 44 },
  cloud: { svg: cloudSvg, size: 56 },
  hub: { svg: hubSvg, size: 48 },
};

export const SYMBOLS: SymbolKind[] = KINDS.map((k) => ({ ...k, symbol: art(ICONS[k.kind].svg), size: ICONS[k.kind].size }));

/** The kinds the user (or the agent) can add to a Topology. */
export const PLACEABLE_SYMBOLS: SymbolKind[] = SYMBOLS.filter((s) => s.group !== null);

const SYMBOLS_BY_KIND = new Map(SYMBOLS.map((s) => [s.kind, s]));

export function symbolByKind(kind: string): SymbolKind | undefined {
  return SYMBOLS_BY_KIND.get(kind);
}

/** The netops block a freshly dropped node of this kind gets. */
export function defaultNetops(sym: KindInfo | undefined): NetopsConfig | undefined {
  if (!sym?.defaultVendor) return undefined;
  return { vendor: sym.defaultVendor, mgmt_ip: "", ...(sym.simulated ? { simulated: true } : {}) };
}

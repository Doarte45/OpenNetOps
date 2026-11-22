import type { Health } from "./types";

/** Area colours: the backbone takes the accent, other areas a fixed palette
 *  in area order, so the same lab keeps the same colours between checks. */
const AREA_PALETTE = ["#5fc4c4", "#d69be0", "#e0a370", "#9fc76b", "#7aa7e8", "#e88aa8", "#c9c27a"];

export function areaColor(area: string, areas: string[]): string {
  if (area === "0.0.0.0") return "var(--accent)";
  const others = areas.filter((a) => a !== "0.0.0.0");
  const i = others.indexOf(area);
  return AREA_PALETTE[(i < 0 ? others.length : i) % AREA_PALETTE.length];
}

export const HEALTH_COLOR: Record<Health, string> = {
  ok: "var(--ok)",
  warn: "var(--warn)",
  err: "var(--err)",
  info: "var(--edge)",
  unknown: "var(--edge)",
};

export const HEALTH_LABEL: Record<Health, string> = {
  ok: "Healthy",
  warn: "Degraded",
  err: "Broken",
  info: "Healthy",
  unknown: "Not checked",
};

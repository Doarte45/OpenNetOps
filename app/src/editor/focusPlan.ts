/** Deciding how (or whether) to move the viewport so some nodes are in view.
 *  Entity chips in the chat call this on every click, so the camera should
 *  move as little as possible: not at all if the target is already visible,
 *  a pan at the current zoom if it fits, and a zoom *out* only as a last resort.
 *  Never zooms in — the user picked their zoom level. */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export type FocusPlan =
  | { kind: "none" }
  /** Center the viewport on this flow-space point at the current zoom. */
  | { kind: "pan"; x: number; y: number }
  /** The target doesn't fit at the current zoom — fit it, zooming out only. */
  | { kind: "fit" };

/** Screen pixels kept clear around the target. */
export const FOCUS_MARGIN = 48;

export function planFocus(target: Box, viewport: Viewport, screen: { width: number; height: number }): FocusPlan {
  const { zoom } = viewport;
  const left = target.x * zoom + viewport.x;
  const top = target.y * zoom + viewport.y;
  const right = left + target.width * zoom;
  const bottom = top + target.height * zoom;
  const visible =
    left >= FOCUS_MARGIN &&
    top >= FOCUS_MARGIN &&
    right <= screen.width - FOCUS_MARGIN &&
    bottom <= screen.height - FOCUS_MARGIN;
  if (visible) return { kind: "none" };

  const fits =
    target.width * zoom <= screen.width - 2 * FOCUS_MARGIN &&
    target.height * zoom <= screen.height - 2 * FOCUS_MARGIN;
  if (fits) return { kind: "pan", x: target.x + target.width / 2, y: target.y + target.height / 2 };
  return { kind: "fit" };
}

/** Bounding box around several boxes. */
export function unionBox(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

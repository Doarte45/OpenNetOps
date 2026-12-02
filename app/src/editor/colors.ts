// Colors stored on Topology shapes, and how they are drawn and edited.

/** The color new text used to be stored with: the dark theme's text color.
 *  Text and shape labels without a color follow the theme's text color, and
 *  this value, found in older .onops files and GNS3 imports, is treated the same. */
const LEGACY_DEFAULT_TEXT_COLOR = "#e6e6e6";

/** Whether a stored text color means "follow the theme". */
export function isThemeTextColor(color: string | undefined): boolean {
  return !color || color.toLowerCase() === LEGACY_DEFAULT_TEXT_COLOR;
}

/** The CSS color to draw a stored text color with. */
export function themedTextColor(color: string | undefined): string {
  return isThemeTextColor(color) ? "var(--text)" : color!;
}

// <input type="color"> requires #rrggbb. Strip any rgba()/named values down to a hex
// it can render; the underlying field still stores whatever the user picks.
export function normalizeColor(c: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return "#" + c.slice(1).split("").map((ch) => ch + ch).join("");
  }
  return "#1f6feb";
}

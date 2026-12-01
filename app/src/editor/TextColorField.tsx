import { useTheme } from "../theme/theme";
import { isThemeTextColor, normalizeColor } from "./colors";

/** The current theme's text color, as #rrggbb for <input type="color">. */
function themeTextHex(): string {
  return normalizeColor(getComputedStyle(document.documentElement).getPropertyValue("--text").trim());
}

/** Text color picker. With no color set it shows the theme's text color; a
 *  "Default" button clears a picked color so the text follows the theme again. */
export function TextColorField({ color, onChange }: { color: string | undefined; onChange: (color: string | undefined) => void }) {
  useTheme(); // re-render on theme change so the swatch shows the new text color
  const followsTheme = isThemeTextColor(color);
  return (
    <div className="color-row">
      <input type="color" value={followsTheme ? themeTextHex() : normalizeColor(color!)} onChange={(e) => onChange(e.target.value)} />
      {!followsTheme && (
        <button className="small" title="Follow the theme's text color" onClick={() => onChange(undefined)}>
          Default
        </button>
      )}
    </div>
  );
}

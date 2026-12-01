import { IconMonitor, IconMoon, IconSun } from "../ui/icons";
import type { ThemePreference } from "../types/theme";
import { cycleThemePreference, nextPreference, useThemePreference } from "./theme";

const LABEL: Record<ThemePreference, string> = {
  system: "System theme",
  light: "Light theme",
  dark: "Dark theme",
};

/** Toolbar button that cycles the theme: system → light → dark. */
export function ThemeToggle() {
  const pref = useThemePreference();
  const Icon = pref === "light" ? IconSun : pref === "dark" ? IconMoon : IconMonitor;
  return (
    <button
      className="toolbar-icon-btn"
      title={`${LABEL[pref]} — click for ${LABEL[nextPreference(pref)].toLowerCase()}`}
      aria-label={`Theme: ${LABEL[pref]}`}
      onClick={cycleThemePreference}
    >
      <Icon />
    </button>
  );
}

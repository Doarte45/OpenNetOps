// The UI theme. The main process owns the user's choice (see electron/window.ts)
// and applies it through Electron's nativeTheme, which drives this window's
// prefers-color-scheme. Here we mirror that onto <html data-theme="...">, where
// the tokens in dark.css and light.css pick it up, and expose the choice to the
// toolbar toggle. A light or dark choice is also applied here, not only through
// prefers-color-scheme: in a browser (the web demo) nothing else changes it.
import { useSyncExternalStore } from "react";
import type { Theme, ThemePreference } from "../types/theme";

const ORDER: ThemePreference[] = ["system", "light", "dark"];

/** The preference after `pref` in the toolbar toggle's cycle. */
export function nextPreference(pref: ThemePreference): ThemePreference {
  return ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length];
}

let preference: ThemePreference = "system";
let theme: Theme = "dark";
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function lightQuery(): MediaQueryList | null {
  return typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: light)") : null;
}

/** The theme on screen for a choice, given whether the system is light. */
export function resolveTheme(pref: ThemePreference, systemLight: boolean): Theme {
  if (pref !== "system") return pref;
  return systemLight ? "light" : "dark";
}

function applyResolvedTheme(): void {
  theme = resolveTheme(preference, lightQuery()?.matches ?? false);
  document.documentElement.dataset.theme = theme;
  notify();
}

/** Apply the theme and follow changes to it. Call once before the first render:
 *  nativeTheme is already set, so the first paint is in the right theme. */
export function initTheme(): void {
  applyResolvedTheme();
  const query = lightQuery();
  query?.addEventListener("change", applyResolvedTheme);
  import.meta.hot?.dispose(() => query?.removeEventListener("change", applyResolvedTheme));
  void window.api?.theme.getPreference().then((saved) => {
    preference = saved;
    applyResolvedTheme();
  });
}

/** Choose a theme; the main process saves and applies it. */
export function setThemePreference(pref: ThemePreference): void {
  preference = pref;
  applyResolvedTheme();
  void window.api?.theme.setPreference(preference);
}

/** Switch to the next theme choice. */
export function cycleThemePreference(): void {
  setThemePreference(nextPreference(preference));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The user's choice, including "system". */
export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, () => preference);
}

/** The theme on screen. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () => theme);
}

// The main window and its theme. The user's theme choice is saved here, in
// userData/appearance.json, and applied through nativeTheme.themeSource: that
// drives the renderer's prefers-color-scheme (which picks the CSS tokens) and
// tells us which colors to give the native window and title-bar overlay. So
// the window opens in the right theme, with no dark flash before the page loads.

import { app, BrowserWindow, nativeTheme, type IpcMain } from "electron";
import { join } from "node:path";
import type { ThemePreference } from "../src/types/theme";
import { JsonStore } from "./jsonStore";

/** Native window colors per theme. They mirror tokens in src/theme/dark.css and
 *  light.css: `background` is --bg, `overlay` is the toolbar's --surface and
 *  `symbol` is the toolbar icon color --text-dim, so the title-bar overlay
 *  reads as part of the toolbar row. */
const WINDOW_COLORS = {
  dark: { background: "#0f0f11", overlay: "#161618", symbol: "#a1a1aa" },
  light: { background: "#f5f5f7", overlay: "#ffffff", symbol: "#55555f" },
};

function currentColors() {
  return WINDOW_COLORS[nativeTheme.shouldUseDarkColors ? "dark" : "light"];
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function recolor(win: BrowserWindow): void {
  const colors = currentColors();
  win.setBackgroundColor(colors.background);
  // The overlay only exists on Windows and Linux; macOS draws traffic lights.
  if (process.platform !== "darwin") {
    win.setTitleBarOverlay({ color: colors.overlay, symbolColor: colors.symbol });
  }
}

/** Apply the saved theme and serve theme:getPreference / theme:setPreference.
 *  Await it before creating the window, so the window opens in that theme. */
export async function initWindowTheme(
  ipcMain: IpcMain,
  getWindow: () => BrowserWindow | null,
  userDataDir: string,
): Promise<void> {
  const fallback = () => ({ theme: "system" as ThemePreference });
  const store = new JsonStore<{ theme: ThemePreference }>(join(userDataDir, "appearance.json"), {
    fallback,
    parse: (raw) => {
      const theme = (raw as { theme?: unknown } | null)?.theme;
      return isThemePreference(theme) ? { theme } : fallback();
    },
  });
  nativeTheme.themeSource = (await store.read()).theme;
  nativeTheme.on("updated", () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) recolor(win);
  });
  ipcMain.handle("theme:getPreference", (): ThemePreference => nativeTheme.themeSource);
  ipcMain.handle("theme:setPreference", async (_e, theme: unknown): Promise<void> => {
    if (!isThemePreference(theme)) return;
    nativeTheme.themeSource = theme;
    await store.update(() => ({ theme }));
  });
}

/** The main window, in the current theme's colors. It stays hidden until its
 *  first paint is ready, so it never shows an empty frame. */
export function createMainWindow(opts: { preloadPath: string; iconPath?: string }): BrowserWindow {
  const colors = currentColors();
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    // Below this the title bar runs out of room (its items collapse to icons
    // by ~700px) and the canvas has no space left beside the panels.
    minWidth: 800,
    minHeight: 560,
    show: false,
    backgroundColor: colors.background,
    icon: opts.iconPath,
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: colors.overlay,
      symbolColor: colors.symbol,
      // 2px shorter than the 40px .toolbar so the overlay's bottom edge clears
      // the divider below the title row (otherwise it clips/faints the line).
      height: 38,
    },
    webPreferences: {
      preload: opts.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  return win;
}

/** Nothing in the app opens windows or navigates; a link that tries to (say,
 *  one in model output) must not load a remote page in a window that carries
 *  the preload API. createMainWindow's own window-open handler then sends
 *  http(s) links to the system browser. */
export function lockDownNavigation(): void {
  app.on("web-contents-created", (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, url) => {
      const devUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
      const sameApp = devUrl ? url.startsWith(new URL(devUrl).origin) : url === contents.getURL();
      if (!sameApp) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}

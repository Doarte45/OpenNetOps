// Single source of truth for keyboard shortcuts, shared by the command
// palette (CommandPalette.tsx) and the help overlay (HelpOverlay.tsx) so the
// two never drift. The actual key handling lives where it always has
// (App.tsx, Canvas.tsx, CanvasToolbar.tsx); this module is descriptive.

/** True on macOS, where the platform modifier renders as ⌘ instead of Ctrl. */
export const isMac =
  typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform);

/** Display glyph for the primary modifier key on this platform. */
export const MOD = isMac ? "⌘" : "Ctrl";

export interface ShortcutDef {
  /** Pre-formatted key combo, e.g. "Ctrl+S" or "6 / L". */
  keys: string;
  desc: string;
}

export interface ShortcutGroup {
  group: string;
  items: ShortcutDef[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    group: "File",
    items: [
      { keys: `${MOD}+N`, desc: "New topology" },
      { keys: `${MOD}+O`, desc: "Open topology" },
      { keys: `${MOD}+S`, desc: "Save" },
      { keys: `${MOD}+Shift+S`, desc: "Save As" },
    ],
  },
  {
    group: "Editing",
    items: [
      { keys: `${MOD}+Z`, desc: "Undo" },
      { keys: `${MOD}+Shift+Z / ${MOD}+Y`, desc: "Redo" },
      { keys: `${MOD}+A`, desc: "Select all" },
      { keys: `${MOD}+C`, desc: "Copy" },
      { keys: `${MOD}+X`, desc: "Cut" },
      { keys: `${MOD}+V`, desc: "Paste" },
      { keys: `${MOD}+D`, desc: "Duplicate" },
      { keys: "Del", desc: "Delete selection" },
      { keys: "Arrows", desc: "Nudge selection (Shift = 10px)" },
    ],
  },
  {
    group: "Tools",
    items: [
      { keys: "1", desc: "Select / rubber-band" },
      { keys: "2", desc: "Pan canvas" },
      { keys: "3", desc: "Rectangle" },
      { keys: "4", desc: "Ellipse" },
      { keys: "5", desc: "Text label" },
      { keys: "6 / L", desc: "Link devices" },
      { keys: "Esc", desc: "Cancel pending link" },
    ],
  },
  {
    group: "General",
    items: [
      { keys: `${MOD}+K`, desc: "Open command palette" },
      { keys: `${MOD}+,`, desc: "Open settings" },
      { keys: `${MOD}+B`, desc: "Show / hide side panel" },
      { keys: `${MOD}+Alt+B`, desc: "Show / hide agent panel" },
      { keys: `${MOD}+J`, desc: "Show / hide terminal" },
      { keys: "? / F1", desc: "Keyboard shortcuts" },
    ],
  },
];

/** Ctrl/Cmd+key shortcuts that mirror context-menu actions. */
export const CLIPBOARD_KEYS: Record<string, "copy" | "cut" | "paste" | "duplicate"> = {
  c: "copy",
  x: "cut",
  v: "paste",
  d: "duplicate",
};

/** Arrow keys and the direction each nudges the selection. */
export const ARROW_STEPS: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

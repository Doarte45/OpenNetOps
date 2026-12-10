// Whether the Settings dialog is open, and on which section. A store so any
// part of the app (the title bar, the composer, a harness banner) can open
// it without App passing callbacks down.

import { create } from "zustand";
import type { AgentHarness } from "../types/harness";

export type SettingsSection = "agents";

interface SettingsDialogState {
  open: boolean;
  section: SettingsSection;
  /** The harness card to scroll to, if any. */
  harness: AgentHarness | null;
  openSettings(to?: { section?: SettingsSection; harness?: AgentHarness }): void;
  closeSettings(): void;
}

export const useSettingsDialog = create<SettingsDialogState>((set) => ({
  open: false,
  section: "agents",
  harness: null,
  openSettings(to) {
    set({ open: true, section: to?.section ?? "agents", harness: to?.harness ?? null });
  },
  closeSettings() {
    set({ open: false, harness: null });
  },
}));

export function openSettings(to?: { section?: SettingsSection; harness?: AgentHarness }): void {
  useSettingsDialog.getState().openSettings(to);
}

/** Settings at the OpenRouter card: its API key and models. */
export function openPiSettings(): void {
  openSettings({ section: "agents", harness: "pi" });
}

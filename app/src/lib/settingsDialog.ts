// Whether the Settings dialog is open, and on which section. A store so any
// part of the app (the title bar, the composer, a harness banner) can open
// it without App passing callbacks down.

import { create } from "zustand";
import type { ChatSessionRecord as ChatSession } from "../types/api";
import type { AgentHarness } from "../types/harness";
import { has } from "./features";

export type SettingsSection = "agents" | "gns3" | "vault" | "appearance" | "about";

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
    if (!has("settings")) return;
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

/** What Settings asks App to do: things that live outside the dialog. */
export interface SettingsActions {
  /** Show a thread, switching topology if it belongs to another. */
  openThread(session: ChatSession): void;
  /** The "Open from GNS3 server" dialog. */
  openGns3(): void;
  /** Unlock the Vault, or manage its credentials when it's unlocked. */
  openVault(): void;
}

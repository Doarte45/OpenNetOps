// Which Terminal sessions are open in the dock under the canvas, and whether
// the dock shows. Shared so the canvas and inspector can open a session on a
// Device without importing the terminal feature.
import { create } from "zustand";
import { has } from "./features";
import { newId } from "./id";

export interface TerminalTab {
  id: string;
  device: string;
  /** The Topology file the session runs on, for its audit record. */
  topologyPath: string | null;
  /** That Topology's `loadSeq`, which tells unsaved ones apart. */
  loadSeq: number;
}

interface TerminalDockState {
  open: boolean;
  /** The open Topology's file and `loadSeq`; new tabs are stamped with them. */
  topologyPath: string | null;
  loadSeq: number;
  tabs: TerminalTab[];
  activeId: string | null;
  toggle(): void;
  setOpen(open: boolean): void;
  /** Show the dock on `device`'s session, starting one if it has none. */
  openDevice(device: string): void;
  activate(id: string): void;
  closeTab(id: string): void;
  /** End every session (another Topology opened). */
  closeAll(): void;
  /** Another Topology opened, or the open one got a (new) file path: Save As,
   *  or first save. */
  setTopology(path: string | null, loadSeq: number): void;
}

export const useTerminalDock = create<TerminalDockState>((set, get) => ({
  open: false,
  topologyPath: null,
  loadSeq: 0,
  tabs: [],
  activeId: null,
  toggle: () => set((s) => ({ open: !s.open && has("terminal") })),
  setOpen: (open) => set({ open: open && has("terminal") }),
  openDevice(device) {
    if (!has("terminal")) return;
    const existing = get().tabs.find((t) => t.device === device);
    if (existing) {
      set({ open: true, activeId: existing.id });
      return;
    }
    const tab = { id: newId(), device, topologyPath: get().topologyPath, loadSeq: get().loadSeq };
    set((s) => ({ open: true, tabs: [...s.tabs, tab], activeId: tab.id }));
  },
  activate: (id) => set({ activeId: id }),
  closeTab(id) {
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === id);
      if (i < 0) return s;
      const tabs = s.tabs.filter((t) => t.id !== id);
      const next = tabs[Math.min(i, tabs.length - 1)];
      return { tabs, activeId: s.activeId === id ? (next?.id ?? null) : s.activeId };
    });
  },
  closeAll: () => set({ tabs: [], activeId: null }),
  setTopology(topologyPath, loadSeq) {
    set((s) => ({ topologyPath, loadSeq, tabs: s.tabs.map((t) => ({ ...t, topologyPath, loadSeq })) }));
  },
}));

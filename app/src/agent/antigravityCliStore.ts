import { create } from "zustand";
import type { AntigravityCliStatus } from "../types/api";
import { useModels } from "./modelStore";

/** Whether the user's Antigravity CLI (agy) install was found. Antigravity
 *  threads can't run without one; OpenNetOps doesn't ship the CLI. Mirrors
 *  claudeCliStore. */
interface AntigravityCliState {
  /** Null until the first check finishes. */
  status: AntigravityCliStatus | null;
  checking: boolean;
  /** Check again (skips main's cache). */
  refresh(): Promise<void>;
  /** Open a file dialog to point at the executable. */
  locate(): Promise<void>;
  /** Forget a manually chosen path and auto-detect again. */
  useAutoDetect(): Promise<void>;
}

export const useAntigravityCli = create<AntigravityCliState>((set, get) => {
  async function run(fn: () => Promise<AntigravityCliStatus | null>): Promise<void> {
    if (get().checking) return;
    set({ checking: true });
    try {
      const status = await fn();
      if (!status) return;
      const wasOk = get().status?.state === "ok";
      set({ status });
      // Found after all: Antigravity's model list can load now, if an
      // Antigravity thread is showing.
      if (status.state === "ok" && !wasOk && useModels.getState().harness === "antigravity") {
        void useModels.getState().loadCatalog();
      }
    } catch (e) {
      console.warn("[antigravity] CLI check failed:", e);
    } finally {
      set({ checking: false });
    }
  }
  return {
    status: null,
    checking: false,
    refresh: () => run(() => window.api.antigravity.cliStatus(true)),
    locate: () => run(() => window.api.antigravity.pickCliPath()),
    useAutoDetect: () => run(() => window.api.antigravity.useAutoDetect()),
  };
});

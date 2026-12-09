import { create } from "zustand";
import type { CliStatus } from "../types/api";
import { CLI_HARNESSES, type CliHarness } from "../types/harness";
import { useModels } from "./modelStore";

/** Whether each CLI harness's install was found. Its threads can't run
 *  without one; OpenNetOps doesn't ship the CLIs. */
interface CliStatusState {
  /** Null until the first check finishes. */
  status: Record<CliHarness, CliStatus | null>;
  checking: Record<CliHarness, boolean>;
  /** Check again (skips main's cache). */
  refresh(harness: CliHarness): Promise<void>;
  /** Open a file dialog to point at the executable. */
  locate(harness: CliHarness): Promise<void>;
  /** Forget a manually chosen path and auto-detect again. */
  useAutoDetect(harness: CliHarness): Promise<void>;
}

function perHarness<T>(value: T): Record<CliHarness, T> {
  return Object.fromEntries(CLI_HARNESSES.map((h) => [h, value])) as Record<CliHarness, T>;
}

export const useCliStatus = create<CliStatusState>((set, get) => {
  async function run(h: CliHarness, fn: () => Promise<CliStatus | null>): Promise<void> {
    if (get().checking[h]) return;
    set((s) => ({ checking: { ...s.checking, [h]: true } }));
    try {
      const status = await fn();
      if (!status) return;
      const wasOk = get().status[h]?.state === "ok";
      set((s) => ({ status: { ...s.status, [h]: status } }));
      // Found after all (installed, or located): the harness's model list
      // can load now, if one of its threads is showing.
      if (status.state === "ok" && !wasOk && useModels.getState().harness === h) {
        void useModels.getState().loadCatalog();
      }
    } catch (e) {
      console.warn(`[${h}] CLI check failed:`, e);
    } finally {
      set((s) => ({ checking: { ...s.checking, [h]: false } }));
    }
  }
  return {
    status: perHarness<CliStatus | null>(null),
    checking: perHarness(false),
    refresh: (h) => run(h, () => window.api[h].cliStatus(true)),
    locate: (h) => run(h, () => window.api[h].pickCliPath()),
    useAutoDetect: (h) => run(h, () => window.api[h].useAutoDetect()),
  };
});

import { create } from "zustand";
import type { ClaudeCliStatus } from "../types/api";
import { useModels } from "./modelStore";

/** Whether the user's Claude Code install was found. Claude threads can't
 *  run without one; OpenNetOps doesn't ship the CLI. */
interface ClaudeCliState {
  /** Null until the first check finishes. */
  status: ClaudeCliStatus | null;
  checking: boolean;
  /** Check again (skips main's cache). */
  refresh(): Promise<void>;
  /** Open a file dialog to point at the executable. */
  locate(): Promise<void>;
  /** Forget a manually chosen path and auto-detect again. */
  useAutoDetect(): Promise<void>;
}

export const useClaudeCli = create<ClaudeCliState>((set, get) => {
  async function run(fn: () => Promise<ClaudeCliStatus | null>): Promise<void> {
    if (get().checking) return;
    set({ checking: true });
    try {
      const status = await fn();
      if (!status) return;
      const wasOk = get().status?.state === "ok";
      set({ status });
      // Found after all (installed, or located): Claude's model list can
      // load now, if a Claude thread is showing.
      if (status.state === "ok" && !wasOk && useModels.getState().harness === "claude") {
        void useModels.getState().loadCatalog();
      }
    } catch (e) {
      console.warn("[claude] CLI check failed:", e);
    } finally {
      set({ checking: false });
    }
  }
  return {
    status: null,
    checking: false,
    refresh: () => run(() => window.api.claude.cliStatus(true)),
    locate: () => run(() => window.api.claude.pickCliPath()),
    useAutoDetect: () => run(() => window.api.claude.setCliPath(null)),
  };
});

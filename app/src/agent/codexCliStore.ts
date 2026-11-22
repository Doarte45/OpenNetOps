import { create } from "zustand";
import type { CodexCliStatus } from "../types/api";
import { useModels } from "./modelStore";

/** Whether the user's Codex install was found. Codex threads can't run
 *  without one; OpenNetOps doesn't ship the CLI. Mirrors claudeCliStore. */
interface CodexCliState {
  /** Null until the first check finishes. */
  status: CodexCliStatus | null;
  checking: boolean;
  /** Check again (skips main's cache). */
  refresh(): Promise<void>;
  /** Open a file dialog to point at the executable. */
  locate(): Promise<void>;
  /** Forget a manually chosen path and auto-detect again. */
  useAutoDetect(): Promise<void>;
}

export const useCodexCli = create<CodexCliState>((set, get) => {
  async function run(fn: () => Promise<CodexCliStatus | null>): Promise<void> {
    if (get().checking) return;
    set({ checking: true });
    try {
      const status = await fn();
      if (!status) return;
      const wasOk = get().status?.state === "ok";
      set({ status });
      // Found after all: Codex's model list can load now, if a Codex thread
      // is showing.
      if (status.state === "ok" && !wasOk && useModels.getState().harness === "codex") {
        void useModels.getState().loadCatalog();
      }
    } catch (e) {
      console.warn("[codex] CLI check failed:", e);
    } finally {
      set({ checking: false });
    }
  }
  return {
    status: null,
    checking: false,
    refresh: () => run(() => window.api.codex.cliStatus(true)),
    locate: () => run(() => window.api.codex.pickCliPath()),
    useAutoDetect: () => run(() => window.api.codex.useAutoDetect()),
  };
});

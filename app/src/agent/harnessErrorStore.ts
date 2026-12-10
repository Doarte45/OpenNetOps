import { create } from "zustand";
import type { CliHarness } from "../types/harness";

/** The last run that failed on a CLI harness in this app session. */
export interface HarnessError {
  at: number;
  /** The thread the run belonged to. */
  threadId: string;
  message: string;
  /** Opened in Settings since it happened. */
  seen: boolean;
}

interface HarnessErrorState {
  /** Kept in memory only: the log file is the durable record. */
  last: Partial<Record<CliHarness, HarnessError>>;
  record(harness: CliHarness, threadId: string, message: string): void;
  /** The user looked at every harness's error. */
  markAllSeen(): void;
}

export const useHarnessErrors = create<HarnessErrorState>((set) => ({
  last: {},
  record(harness, threadId, message) {
    set((s) => ({ last: { ...s.last, [harness]: { at: Date.now(), threadId, message, seen: false } } }));
  },
  markAllSeen() {
    set((s) => {
      const entries = Object.entries(s.last) as [CliHarness, HarnessError][];
      if (entries.every(([, e]) => e.seen)) return s;
      return { last: Object.fromEntries(entries.map(([h, e]) => [h, { ...e, seen: true }])) };
    });
  },
}));

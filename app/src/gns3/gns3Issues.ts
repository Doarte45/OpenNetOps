/**
 * The GNS3 banner's state: whether a sync is running, and the problems it
 * shows under the sync chip (each dismissable). Kept apart from gns3Sync so
 * the node store can report into it without an import cycle.
 */

import { create } from "zustand";

export interface SyncIssue {
  id: number;
  message: string;
}

interface SyncUiState {
  /** Pushing changes or refreshing right now. */
  busy: boolean;
  issues: SyncIssue[];
  dismiss(id: number): void;
  dismissAll(): void;
}

export const useGns3SyncUi = create<SyncUiState>((set) => ({
  busy: false,
  issues: [],
  dismiss(id) {
    set((s) => ({ issues: s.issues.filter((i) => i.id !== id) }));
  },
  dismissAll() {
    set({ issues: [] });
  },
}));

let issueSeq = 0;
const MAX_ISSUES = 6;
/** Collectors for flushGns3() callers waiting on a run's messages. */
export const issueCollectors = new Set<string[]>();

/** Show a GNS3-related problem in the canvas banner. */
export function reportGns3Issue(message: string): void {
  for (const c of issueCollectors) c.push(message);
  issueSeq += 1;
  const issue = { id: issueSeq, message };
  useGns3SyncUi.setState((s) => ({ issues: [...s.issues, issue].slice(-MAX_ISSUES) }));
}

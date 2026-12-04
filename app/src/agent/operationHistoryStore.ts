import { create } from "zustand";
import type { OperationRecord } from "../types/api";
import type { BatchResult, Mode } from "../lib/sidecar";
import { newId } from "../lib/id";

export type { OperationRecord };

interface OperationHistoryState {
  /** All known operation records, hydrated from main on mount. */
  records: OperationRecord[];
  /** True once hydrate() has finished. */
  hydrated: boolean;

  hydrate(): Promise<void>;
  /** Prepend a record (newest-first) and persist it if it has a topology path.
   *  Ephemeral records (path === null) stay in memory until the project is
   *  saved, at which point rebindEphemeralToPath() persists them. */
  add(record: OperationRecord): void;
  remove(id: string): Promise<void>;
  /** Drop every record for a given path (locally + on disk). */
  clearForPath(path: string | null): Promise<void>;
  /** When an unsaved project is saved, attach its in-memory records to the new
   *  path and persist them. */
  rebindEphemeralToPath(newPath: string): Promise<void>;
}

export const useOperationHistory = create<OperationHistoryState>((set, get) => ({
  records: [],
  hydrated: false,

  async hydrate() {
    try {
      const records = await window.api.operations.list();
      set({ records, hydrated: true });
    } catch (e) {
      console.warn("[operations] hydrate failed:", e);
      set({ hydrated: true });
    }
  },

  add(record) {
    set((s) => ({ records: [record, ...s.records] }));
    if (record.topologyPath !== null) {
      void window.api.operations.save(record).catch((e) =>
        console.warn("[operations] save failed:", e),
      );
    }
  },

  async remove(id) {
    const target = get().records.find((r) => r.id === id);
    set((s) => ({ records: s.records.filter((r) => r.id !== id) }));
    if (target && target.topologyPath !== null) {
      try {
        await window.api.operations.remove(id);
      } catch (e) {
        console.warn("[operations] remove failed:", e);
      }
    }
  },

  async clearForPath(path) {
    const doomed = get().records.filter((r) => r.topologyPath === path);
    set((s) => ({ records: s.records.filter((r) => r.topologyPath !== path) }));
    if (path === null || doomed.length === 0) return; // ephemeral records never hit disk
    if (window.api.operations.removeMany) {
      try {
        await window.api.operations.removeMany(doomed.map((r) => r.id));
      } catch (e) {
        console.warn("[operations] clearForPath removeMany failed:", e);
      }
      return;
    }
    for (const r of doomed) {
      try {
        await window.api.operations.remove(r.id);
      } catch (e) {
        console.warn("[operations] clearForPath remove failed:", e);
      }
    }
  },

  async rebindEphemeralToPath(newPath) {
    const rebound: OperationRecord[] = [];
    set((s) => ({
      records: s.records.map((r) => {
        if (r.topologyPath !== null) return r;
        const next = { ...r, topologyPath: newPath };
        rebound.push(next);
        return next;
      }),
    }));
    if (rebound.length === 0) return;
    if (window.api.operations.saveMany) {
      try {
        await window.api.operations.saveMany(rebound);
      } catch (e) {
        console.warn("[operations] rebindEphemeralToPath saveMany failed:", e);
      }
      return;
    }
    for (const r of rebound) {
      try {
        await window.api.operations.save(r);
      } catch (e) {
        console.warn("[operations] rebindEphemeralToPath save failed:", e);
      }
    }
  },
}));

/** Records for a topology path, newest-first. */
export function recordsForPath(
  records: OperationRecord[],
  path: string | null,
): OperationRecord[] {
  return records
    .filter((r) => r.topologyPath === path)
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** Derive the dominant mode of a record for filtering. Rejected records have
 *  null batches but are always config (only config batches need approval). */
export function recordMode(record: OperationRecord): Mode {
  if (record.approval === "rejected") return "config";
  if (record.batches && record.batches.some((b) => b.mode === "config")) {
    return "config";
  }
  return "show";
}

export interface RecordOperationInput {
  source: OperationRecord["source"];
  request: string;
  topologyPath: string | null;
  startedAt: number;
  durationMs: number;
  approval: OperationRecord["approval"];
  devices: string[];
  batches: BatchResult[] | null;
  error?: string;
}

/** Status of an Operation from its approval, error and Batch results. */
export function deriveStatus(input: RecordOperationInput): OperationRecord["status"] {
  if (input.approval === "rejected") return "rejected";
  if (input.error) return "failed";
  const batches = input.batches;
  if (!batches || batches.length === 0) return "failed";
  const failed = batches.filter((b) => !b.ok).length;
  if (failed === 0) return "ok";
  if (failed === batches.length) return "failed";
  return "partial";
}

/** Build an OperationRecord and append it to the history store. The Operation
 *  runner (operationRunner.ts) is its only caller, so every Source — agent,
 *  Quick action, State check — is audited the same way. */
export function recordOperation(input: RecordOperationInput): OperationRecord {
  const record: OperationRecord = {
    id: newId(),
    topologyPath: input.topologyPath,
    startedAt: input.startedAt,
    durationMs: input.durationMs,
    source: input.source,
    request: input.request,
    approval: input.approval,
    devices: input.devices,
    status: deriveStatus(input),
    batches: input.batches,
    ...(input.error ? { error: input.error } : {}),
  };
  useOperationHistory.getState().add(record);
  return record;
}

export interface TerminalSessionInput {
  device: string;
  topologyPath: string | null;
  startedAt: number;
  endedAt: number;
  transcript: string;
  changed: boolean;
  error?: string;
}

/** Record a closed Terminal session. It is not an Operation (no Approval;
 *  see docs/adr/0002-terminal-sessions.md) but is audited alongside them,
 *  with what it showed on screen as its one result. */
export function recordTerminalSession(input: TerminalSessionInput): OperationRecord {
  const durationMs = Math.max(0, input.endedAt - input.startedAt);
  const ok = !input.error;
  const record: OperationRecord = {
    id: newId(),
    topologyPath: input.topologyPath,
    startedAt: input.startedAt,
    durationMs,
    source: "terminal",
    request: `Terminal session on ${input.device}`,
    approval: "not_required",
    devices: [input.device],
    status: ok ? "ok" : "failed",
    batches: [
      {
        device: input.device,
        mode: input.changed ? "config" : "show",
        ok,
        error: input.error ?? null,
        results: [{ command: "terminal session", output: input.transcript, truncated: false, duration_ms: durationMs }],
      },
    ],
    ...(input.error ? { error: input.error } : {}),
  };
  useOperationHistory.getState().add(record);
  return record;
}

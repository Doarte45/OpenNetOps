// Validation for persisted OperationRecords (operations.json). Kept out of
// main.ts so it can be unit-tested without Electron.

import type { OperationRecord, OperationSource } from "../src/types/api";

export const OPERATION_SOURCES = ["agent", "quick_action", "state_check", "terminal"] as const satisfies readonly OperationSource[];

export function isOperationSource(v: unknown): v is OperationSource {
  return (OPERATION_SOURCES as readonly unknown[]).includes(v);
}

export function isOperationRecord(v: unknown): v is OperationRecord {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    (o.topologyPath === null || typeof o.topologyPath === "string") &&
    typeof o.startedAt === "number" &&
    typeof o.durationMs === "number" &&
    isOperationSource(o.source) &&
    typeof o.request === "string" &&
    (o.approval === "approved" ||
      o.approval === "rejected" ||
      o.approval === "not_required") &&
    Array.isArray(o.devices) &&
    (o.status === "ok" ||
      o.status === "partial" ||
      o.status === "failed" ||
      o.status === "rejected") &&
    (o.batches === null || Array.isArray(o.batches)) &&
    (o.error === undefined || typeof o.error === "string")
  );
}

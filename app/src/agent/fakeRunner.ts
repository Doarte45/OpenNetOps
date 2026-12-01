// Test helper: an Operation runner over fake ports that records every call.
// Imported by tests only.
import type { Batch, BatchResult } from "../lib/sidecar";
import type { RuntimeStatus } from "./runtimeStatusStore";
import { deriveStatus, type OperationRecord, type RecordOperationInput } from "./operationHistoryStore";
import { createOperationRunner, type OperationRunnerPorts, type RunnerDevice } from "./operationRunner";

/** A successful result for `b`, every command printing `output`. */
export function ok(b: Batch, output = "out"): BatchResult {
  return {
    device: b.device,
    mode: b.mode,
    ok: true,
    error: null,
    results: b.commands.map((command) => ({ command, output, truncated: false, duration_ms: 1 })),
  };
}

export interface FakeRunnerOptions extends Partial<OperationRunnerPorts> {
  /** How the sidecar answers each Batch (default: ok). May throw. */
  answer?: (b: Batch) => Promise<BatchResult> | BatchResult;
  /** Devices in the Topology (default: one simulated "sim1"). */
  devices?: RunnerDevice[];
  /** The open document; mutate the returned `doc` to change it mid-run. */
  doc?: { filePath: string | null; loadSeq: number };
}

/** A runner whose sidecar, Approval, Vault and history are fakes. Approval
 *  says yes and the Vault is locked unless overridden. */
export function fakeRunner({ answer = ok, devices, doc: initialDoc, ...over }: FakeRunnerOptions = {}) {
  const calls = {
    executed: [] as Batch[][],
    approvals: 0,
    unlocks: [] as string[],
    status: [] as [string, RuntimeStatus][],
    records: [] as OperationRecord[],
  };
  const doc = { ...(initialDoc ?? { filePath: null, loadSeq: 0 }) };
  const ports: OperationRunnerPorts = {
    sidecar: {
      execute: async (batches: Batch[]) => {
        calls.executed.push(batches);
        return { batches: await Promise.all(batches.map(async (b) => answer(b))) };
      },
    },
    requestApproval: async () => {
      calls.approvals += 1;
      return "approve";
    },
    requestUnlock: async (ctx) => {
      calls.unlocks.push(ctx);
      return true;
    },
    isVaultUnlocked: () => false,
    getDevices: () => devices ?? [{ name: "sim1", vendor: "vyos", simulated: true }],
    getDocument: () => ({ ...doc }),
    setRuntimeStatus: (d, s) => calls.status.push([d, s]),
    recordOperation: (input: RecordOperationInput) => {
      const record = { ...input, id: String(calls.records.length), status: deriveStatus(input) } as OperationRecord;
      calls.records.push(record);
      return record;
    },
    ...over,
  };
  return { runner: createOperationRunner(ports), calls, doc };
}

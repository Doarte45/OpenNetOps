/**
 * The Operation runner: the single place every Operation (running command
 * Batches on Devices) goes through, whatever its Source — the agent's
 * run_commands tool, a Quick action, or a State check — so that unlocking the
 * Vault, Approval, device run status and the audit record follow one set of
 * rules.
 *
 * Everything it touches is passed in (see OperationRunnerPorts), so it has no
 * React or global-store dependencies and tests can hand it fakes.
 */

import type { Batch, BatchResult, SidecarClient } from "../lib/sidecar";
import type { ApprovalDecision, ApprovalRequest } from "./tools";
import type { RuntimeStatus } from "./runtimeStatusStore";
import { isAutomatable } from "../lib/hosts";
import { useSimPath, type SimPath } from "../lib/simPath";
import {
  deriveStatus,
  type OperationRecord,
  type RecordOperationInput,
} from "./operationHistoryStore";

export interface OperationRunnerPorts {
  sidecar: Pick<SidecarClient, "execute">;
  /** Ask the user for Approval. Only ever called with `kind: "commands"`. */
  requestApproval: (req: Extract<ApprovalRequest, { kind: "commands" }>) => Promise<ApprovalDecision>;
  /** Prompt the user to unlock the Vault; true once unlocked, false if declined. */
  requestUnlock: (context: string) => Promise<boolean>;
  isVaultUnlocked: () => boolean;
  /** The Devices of the open Topology (name + Vendor), read fresh per run. */
  getDevices: () => RunnerDevice[];
  /** The open document: its file path (null while unsaved) and its load
   *  sequence, which changes whenever another document is opened. */
  getDocument: () => { filePath: string | null; loadSeq: number };
  setRuntimeStatus: (device: string, status: RuntimeStatus) => void;
  recordOperation: (input: RecordOperationInput) => OperationRecord;
  /** Store a Simulated device's configuration on its Node after a commit. */
  saveSimConfig?: (device: string, config: string[]) => void;
  /** Draw a simulated ping/traceroute's path on the canvas (default: the
   *  shared path the canvas shows). */
  showSimPath?: (path: SimPath) => void;
}

export interface RunnerDevice {
  name: string;
  vendor: string;
  simulated?: boolean;
}

export interface OperationRequest {
  source: OperationRecord["source"];
  /** Human label for the audit record ("Check state", the user's message…). */
  request: string;
  batches: Batch[];
  /** A run aborted before its Batches are sent never executes. */
  signal?: AbortSignal;
  /** Wording of the Vault unlock prompt, given the Devices that need it. */
  unlockContext?: (realTargets: string[]) => string;
  /** Called once the Vault and Approval gates have passed, just before
   *  anything is sent. The caller may abort `signal` here to back out. */
  onStart?: () => void;
  /** Called as each Batch finishes (in completion order), already redacted.
   *  `index` is the Batch's position in `batches`. */
  onBatch?: (result: BatchResult, index: number) => void;
  /** Applied to every BatchResult before it is reported, recorded or
   *  returned — e.g. to mask secrets in device output. */
  redact?: (result: BatchResult) => BatchResult;
}

export interface OperationOutcome {
  /**
   * - ok / partial / failed: the Batches were sent; how many failed.
   * - rejected: Approval was refused (or the run was aborted while it was
   *   pending). Nothing ran; a "rejected" record was written.
   * - declined: nothing ran and nothing was recorded — the user left the
   *   Vault locked, or the run was aborted before Approval was needed.
   */
  status: OperationRecord["status"] | "declined";
  /** One result per Batch, in the order given (a sidecar call that threw
   *  becomes a failed result carrying the error). Empty unless executed. */
  batches: BatchResult[];
  /** Text for the transcript / model: formatted results or the reason. */
  text: string;
  /** Set when no Batch produced a result because every sidecar call threw. */
  error?: string;
  /** The audit record; absent only for "declined". */
  record?: OperationRecord;
}

export interface OperationRunner {
  run(op: OperationRequest): Promise<OperationOutcome>;
}

export const DECLINED_UNLOCK_TEXT =
  "User declined to unlock the credential store; commands targeting real devices were not run.";
export const REJECTED_COMMANDS_TEXT = "User rejected the config batch. No commands were executed.";

/** Names of Batch targets that are not Simulated devices and therefore need
 *  the Vault. Matching is case-insensitive; unknown device names count as
 *  real (conservative — the backend rejects them anyway). */
export function realDeviceTargets(batches: Pick<Batch, "device">[], devices: RunnerDevice[]): string[] {
  const byName = new Map(devices.map((d) => [d.name.toLowerCase(), d]));
  const targets: string[] = [];
  for (const b of batches) {
    const d = byName.get(b.device.toLowerCase());
    if (d?.simulated) continue;
    if (!targets.includes(b.device)) targets.push(b.device);
  }
  return targets;
}

/** Names of Batch targets whose OS can't be automated yet (case-insensitive
 *  like realDeviceTargets). An Operation targeting any of them is refused. */
export function diagramOnlyTargets(
  batches: Pick<Batch, "device">[],
  devices: { name: string; vendor: string }[],
): string[] {
  const vendorByName = new Map(devices.map((d) => [d.name.toLowerCase(), d.vendor]));
  const names = batches.map((b) => b.device).filter((d) => !isAutomatable(vendorByName.get(d.toLowerCase())));
  return [...new Set(names)];
}

/** Plain-text rendering of Batch results, as the transcript shows them. */
export function formatBatchResults(results: BatchResult[]): string {
  const lines: string[] = [];
  for (const b of results) {
    lines.push(`== ${b.device} [${b.mode}] ${b.ok ? "OK" : "FAIL"} ==`);
    if (b.error) lines.push(`error: ${b.error}`);
    for (const r of b.results) {
      lines.push(`$ ${r.command}    (${r.duration_ms} ms${r.truncated ? ", truncated" : ""})`);
      lines.push(r.output);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createOperationRunner(ports: OperationRunnerPorts): OperationRunner {
  return {
    async run(op) {
      const { source, request, batches, signal } = op;
      const startedAt = Date.now();
      const start = ports.getDocument();
      /** Another document was opened since the run started: device names and
       *  status there mean nothing for this run. */
      const stale = () => ports.getDocument().loadSeq !== start.loadSeq;
      const setStatus = (device: string, st: RuntimeStatus) => {
        if (!stale()) ports.setRuntimeStatus(device, st);
      };
      // The path read at the end of the run: a Save during the run gives an
      // unsaved Topology its path (without a new loadSeq). If another
      // document was opened meanwhile, the run still belongs to the one it
      // started on.
      const topologyPath = () => (stale() ? start.filePath : ports.getDocument().filePath);
      const devices = [...new Set(batches.map((b) => b.device))];
      const needsApproval = batches.some((b) => b.mode === "config");
      const declined = (): OperationOutcome => ({ status: "declined", batches: [], text: DECLINED_UNLOCK_TEXT });

      // ---- Diagram-only OS: nothing to connect to, refuse before any prompt ----
      const unreachable = diagramOnlyTargets(batches, ports.getDevices());
      if (unreachable.length > 0) {
        const text =
          `No commands were sent: ${unreachable.join(", ")} run an OS that can't be automated yet ` +
          "(Windows is diagram-only for now).";
        return { status: "declined", batches: [], text };
      }

      // ---- Vault ----
      const realTargets = realDeviceTargets(batches, ports.getDevices());
      if (realTargets.length > 0 && !ports.isVaultUnlocked()) {
        const context =
          op.unlockContext?.(realTargets) ?? `Commands will run on real device(s): ${realTargets.join(", ")}.`;
        const ok = await ports.requestUnlock(context);
        if (!ok || signal?.aborted) return declined();
      }

      // ---- Approval ----
      if (needsApproval) {
        const decision = await ports.requestApproval({ kind: "commands", batches });
        // A run stopped while the bubble was up must never execute, whatever
        // the bubble later resolved to.
        if (decision === "reject" || signal?.aborted) {
          const record = ports.recordOperation({
            source,
            request,
            topologyPath: topologyPath(),
            loadSeq: start.loadSeq,
            startedAt,
            durationMs: Date.now() - startedAt,
            approval: "rejected",
            devices,
            batches: null,
          });
          return { status: "rejected", batches: [], text: REJECTED_COMMANDS_TEXT, record };
        }
      }

      op.onStart?.();
      if (signal?.aborted) return declined();

      // ---- Execute: stream all batches over one HTTP connection when supported ----
      for (const b of batches) setStatus(b.device, "running");
      const redact = op.redact ?? ((r: BatchResult) => r);
      const errors: (string | null)[] = batches.map(() => null);
      const finalizeBatch = (batch: Batch, raw: BatchResult, i: number): BatchResult => {
        // Before redaction: the stored configuration must stay whole.
        if (raw.sim_config && !stale()) ports.saveSimConfig?.(raw.device, raw.sim_config);
        // The latest probe's path is the one shown.
        let path: SimPath | null | undefined;
        for (let k = raw.results.length - 1; k >= 0; k--) {
          if (raw.results[k].sim_path) {
            path = raw.results[k].sim_path;
            break;
          }
        }
        if (path && !stale()) (ports.showSimPath ?? useSimPath.getState().show)(path);
        const result = redact(raw);
        setStatus(batch.device, result.ok ? "success" : "failed");
        op.onBatch?.(result, i);
        return result;
      };

      let results: BatchResult[];
      const streamFn = (ports.sidecar as { executeStream?: SidecarClient["executeStream"] }).executeStream;
      if (batches.length > 1 && typeof streamFn === "function") {
        const out: (BatchResult | undefined)[] = new Array(batches.length);
        try {
          await streamFn.call(ports.sidecar, batches, (raw, idx) => {
            if (idx >= 0 && idx < batches.length) out[idx] = finalizeBatch(batches[idx], raw, idx);
          });
        } catch (e) {
          const msg = errorMessage(e);
          for (let i = 0; i < batches.length; i++) {
            if (!out[i]) {
              errors[i] = msg;
              out[i] = finalizeBatch(
                batches[i],
                { device: batches[i].device, mode: batches[i].mode, ok: false, error: msg, results: [] },
                i,
              );
            }
          }
        }
        results = batches.map(
          (b, i) =>
            out[i] ??
            finalizeBatch(
              b,
              { device: b.device, mode: b.mode, ok: false, error: "no result", results: [] },
              i,
            ),
        );
      } else {
        results = await Promise.all(
          batches.map(async (batch, i): Promise<BatchResult> => {
            let result: BatchResult;
            try {
              const response = await ports.sidecar.execute([batch]);
              result = response.batches[0] ?? {
                device: batch.device,
                mode: batch.mode,
                ok: false,
                error: "no result",
                results: [],
              };
            } catch (e) {
              errors[i] = errorMessage(e);
              result = { device: batch.device, mode: batch.mode, ok: false, error: errors[i], results: [] };
            }
            return finalizeBatch(batch, result, i);
          }),
        );
      }

      // Nothing came back at all: the sidecar is unreachable or broken. The
      // record keeps no per-Batch results, only the error.
      const allThrew = errors.length > 0 && errors.every((e) => e !== null);
      const error = allThrew ? errors.find((e) => e !== null)! : undefined;
      const input: RecordOperationInput = {
        source,
        request,
        topologyPath: topologyPath(),
        loadSeq: start.loadSeq,
        startedAt,
        durationMs: Date.now() - startedAt,
        approval: needsApproval ? "approved" : "not_required",
        devices,
        batches: allThrew ? null : results,
        ...(error !== undefined ? { error } : {}),
      };
      const record = ports.recordOperation(input);
      return {
        status: deriveStatus(input),
        batches: results,
        text: error !== undefined ? error : formatBatchResults(results),
        ...(error !== undefined ? { error } : {}),
        record,
      };
    },
  };
}

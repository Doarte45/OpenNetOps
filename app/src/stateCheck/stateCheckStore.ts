/**
 * "Check state": collect from every supported device in parallel, run the
 * cross-device checks, and (optionally) have the LLM write a short summary.
 * The latest snapshot lives here; the canvas lenses and the State panel read
 * it, and it's dropped when another topology is opened.
 */

import { create } from "zustand";
import type { BatchResult, SidecarClient } from "../lib/sidecar";
import { useTopology, type OnopsNode } from "../editor/topologyStore";
import { useGns3 } from "../gns3/gns3Store";
import type { OperationRunner } from "../agent/operationRunner";
import { useModels } from "../agent/modelStore";
import { sidecarComplete } from "../agent/sidecarComplete";
import { runChecks } from "./checks";
import { snapshotDigest, SUMMARY_SYSTEM_PROMPT } from "./digest";
import { parseVyos, redactSecrets, VYOS_COMMAND_LIST, VYOS_COMMANDS } from "./vyos";
import type { DeviceResult, Snapshot } from "./types";

export type Lens = "physical" | "health" | "ospf";
export type DeviceProgress = "pending" | "running" | "done" | "failed";

export interface SummaryState {
  status: "idle" | "loading" | "ready" | "error" | "agent";
  text: string | null;
}

interface StateCheckStore {
  running: boolean;
  progress: Record<string, DeviceProgress>;
  snapshot: Snapshot | null;
  summary: SummaryState;
  /** A run that couldn't start (vault left locked, nothing to check). */
  error: string | null;
  lens: Lens;
  selectedFindingId: string | null;
  /** Bumped to ask the app to show the State panel. */
  panelRequest: number;
  setLens(lens: Lens): void;
  selectFinding(id: string | null): void;
  requestPanel(): void;
}

export const useStateCheck = create<StateCheckStore>((set) => ({
  running: false,
  progress: {},
  snapshot: null,
  summary: { status: "idle", text: null },
  error: null,
  lens: "physical",
  selectedFindingId: null,
  panelRequest: 0,
  setLens: (lens) => set({ lens }),
  selectFinding: (id) => set({ selectedFindingId: id }),
  requestPanel: () => set((s) => ({ panelRequest: s.panelRequest + 1 })),
}));

/** Drop the results: a snapshot belongs to the document it was taken on.
 *  The app calls this whenever another topology is opened. */
export function resetStateCheck(): void {
  useStateCheck.setState({
    // A run still in flight belongs to the previous document; it bails out
    // without touching this store once its commands return (see doRun).
    running: false,
    snapshot: null,
    progress: {},
    summary: { status: "idle", text: null },
    error: null,
    lens: "physical",
    selectedFindingId: null,
  });
}

/** Hosts, not network devices: never checked, and not reported as such. */
const END_HOST_VENDORS = ["linux", "vpcs"];

/** Vendors with a state profile. */
export const STATE_CHECK_VENDORS = ["vyos"];

const MAX_LINES = 5000;

function isDevice(n: OnopsNode): boolean {
  return !n.shape;
}

/** Why a device won't be checked, or null if it will. */
function skipReason(n: OnopsNode): string | null {
  const vendor = n.netops?.vendor;
  if (!vendor) return "No OS set";
  if (vendor === "fake") return "Simulated device";
  if (!STATE_CHECK_VENDORS.includes(vendor)) return `No state check for ${vendor} yet (VyOS only for now)`;
  const g = useGns3.getState();
  const st = n.gns3?.node_id && g.live ? g.status[n.gns3.node_id] : null;
  if (st === "stopped" || st === "suspended") return `${st === "stopped" ? "Stopped" : "Suspended"} in GNS3`;
  return null;
}

export interface RunOptions {
  /** For the LLM summary. */
  sidecar: SidecarClient;
  /** Runs the show Batches (and asks for the Vault if it is locked). */
  runner: OperationRunner;
  /** Write the LLM summary afterwards (the agent's tool skips it: the agent
   *  is the summary). */
  summarize: boolean;
}

let inflight: { loadSeq: number; promise: Promise<Snapshot | null> } | null = null;

/** Run a state check (or join the one already running on this document).
 *  Resolves null when it couldn't start, or when another document was opened
 *  before it finished; the reason (if any) is in the store's `error`. */
export function runStateCheck(opts: RunOptions): Promise<Snapshot | null> {
  const loadSeq = useTopology.getState().loadSeq;
  // A run on a previous document can't answer for this one.
  if (inflight && inflight.loadSeq === loadSeq) return inflight.promise;
  const run: { loadSeq: number; promise: Promise<Snapshot | null> } = {
    loadSeq,
    promise: Promise.resolve(null),
  };
  run.promise = doRun(opts, loadSeq).finally(() => {
    if (inflight === run) inflight = null;
  });
  inflight = run;
  return run.promise;
}

async function doRun(opts: RunOptions, loadSeq: number): Promise<Snapshot | null> {
  /** Another document was opened since this run started: its results (and
   *  device names) mean nothing there, so nothing may be written back. */
  const stale = () => useTopology.getState().loadSeq !== loadSeq;
  const { nodes, links } = useTopology.getState();
  // Nodes without an OS (switches, clouds, NAT) aren't checked or listed.
  const devices = nodes.filter((n) => isDevice(n) && !!n.netops?.vendor);
  const targets = devices.filter((n) => skipReason(n) === null);
  if (targets.length === 0) {
    useStateCheck.setState({
      error:
        devices.length === 0
          ? "There are no devices on the canvas."
          : "None of the devices can be checked: state checks support VyOS for now, and the device must be running.",
    });
    return null;
  }
  const results: Record<string, DeviceResult> = {};
  for (const n of devices) {
    const reason = skipReason(n);
    if (reason)
      results[n.id] = {
        status: "skipped",
        nodeId: n.id,
        name: n.name,
        vendor: n.netops?.vendor ?? "?",
        reason,
        quiet: END_HOST_VENDORS.includes(n.netops?.vendor ?? ""),
      };
  }

  const setProgress = (id: string, p: DeviceProgress) => {
    if (!stale()) useStateCheck.setState((s) => ({ progress: { ...s.progress, [id]: p } }));
  };
  const controller = new AbortController();
  let startedAt = Date.now();
  const outcome = await opts.runner.run({
    source: "state_check",
    request: "Check state",
    batches: targets.map((n) => ({
      device: n.name,
      mode: "show" as const,
      commands: VYOS_COMMAND_LIST,
      max_lines: MAX_LINES,
    })),
    signal: controller.signal,
    unlockContext: () => `Checking state runs show commands on ${targets.map((n) => n.name).join(", ")}.`,
    onStart: () => {
      // Opened another document while the Vault prompt was up.
      if (stale()) return controller.abort();
      startedAt = Date.now();
      useStateCheck.setState({
        running: true,
        error: null,
        progress: Object.fromEntries(targets.map((n) => [n.id, "running" as DeviceProgress])),
      });
    },
    // The OSPF config carries authentication keys: mask them before the
    // output is kept anywhere (snapshot, operation history, panel).
    redact: redactVyosResult,
    onBatch: (b, i) => {
      const n = targets[i];
      const vendor = n.netops!.vendor;
      const raw = b.results.map((r) => ({ command: r.command, output: r.output }));
      results[n.id] = b.ok
        ? { status: "ok", nodeId: n.id, name: n.name, vendor, facts: parseVyos(raw) }
        : { status: "failed", nodeId: n.id, name: n.name, vendor, error: b.error ?? "no result", raw };
      setProgress(n.id, b.ok ? "done" : "failed");
    },
  });
  if (outcome.status === "declined") {
    if (!stale()) {
      useStateCheck.setState({ error: "The credential vault is locked, so the devices couldn't be reached." });
    }
    return null;
  }

  if (stale()) {
    // Don't leave `running` stuck, unless a newer run (on the new document)
    // owns it now.
    if (!inflight || inflight.loadSeq === loadSeq) useStateCheck.setState({ running: false });
    return null;
  }

  // Check against the topology as it is now (it may have been edited while
  // the commands ran).
  const now = useTopology.getState();
  const checked = runChecks({ nodes: now.nodes, links: now.links, devices: results });
  const snapshot: Snapshot = { ...checked, at: Date.now(), durationMs: Date.now() - startedAt };

  useStateCheck.setState((s) => ({
    running: false,
    snapshot,
    selectedFindingId: null,
    lens: s.lens === "physical" ? "health" : s.lens,
    summary: opts.summarize ? { status: "loading", text: null } : { status: "agent", text: null },
  }));
  if (opts.summarize) void writeSummary(opts.sidecar, snapshot);
  return snapshot;
}

/** Mask the secrets in a VyOS Batch's `show configuration` output. */
function redactVyosResult(b: BatchResult): BatchResult {
  return {
    ...b,
    results: b.results.map((r) =>
      r.command === VYOS_COMMANDS.config ? { ...r, output: redactSecrets(r.output) } : r,
    ),
  };
}

/** (Re)write the LLM summary for the current snapshot. */
export async function writeSummary(sidecar: SidecarClient, snapshot: Snapshot): Promise<void> {
  const { nodes, links } = useTopology.getState();
  useStateCheck.setState({ summary: { status: "loading", text: null } });
  const result = await sidecarComplete(
    sidecar,
    {
      model: useModels.getState().selectedModel.id,
      system: SUMMARY_SYSTEM_PROMPT,
      user: snapshotDigest(snapshot, nodes, links),
      maxTokens: 2000,
      temperature: 0.2,
    },
    "stateCheckSummary",
  );
  // A newer check replaced this one while the summary was being written.
  if (useStateCheck.getState().snapshot !== snapshot) return;
  useStateCheck.setState({
    summary: result ? { status: "ready", text: result.text } : { status: "error", text: null },
  });
}

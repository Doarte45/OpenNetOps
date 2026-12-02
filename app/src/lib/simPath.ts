/**
 * The path a simulated ping or traceroute took, as the sidecar reports it,
 * and the one the canvas is showing. Written by the Operation runner (and
 * the chat's "Show on canvas"), drawn by the editor.
 */

import { create } from "zustand";

export interface SimHop {
  from: string;
  from_iface: string;
  to: string;
  to_iface: string;
}

export type SimOutcome =
  | "reached"
  | "no_route"
  | "blackhole"
  | "host_unreachable"
  | "left_simulation"
  | "ttl_exceeded"
  | "dropped";

export interface SimTrace {
  hops: SimHop[];
  outcome: SimOutcome;
  /** The Device where the trace ended. */
  at: string;
  /** For left_simulation: the Node the traffic went to. */
  outside: string | null;
}

export interface SimPath {
  source: string;
  destination: string;
  command: string;
  forward: SimTrace;
  /** The reply's way back from whatever answered, if anything did. */
  reverse: SimTrace | null;
}

/** Why a trace stopped, in a few words. */
export const OUTCOME_TEXT: Record<SimOutcome, string> = {
  reached: "reached",
  no_route: "no route",
  blackhole: "blackhole route",
  host_unreachable: "no ARP reply",
  left_simulation: "leaves the simulation",
  ttl_exceeded: "routing loop",
  dropped: "dropped (not a router)",
};

/** One line for the path: how far it got, and where and why it failed. */
export function describePath(p: SimPath): string {
  const head = `${p.source} → ${p.destination}`;
  const f = p.forward;
  if (f.outcome === "left_simulation") return `${head} · leaves the simulation at ${f.outside}`;
  if (f.outcome !== "reached") return `${head} · ${OUTCOME_TEXT[f.outcome]} at ${f.at}`;
  const r = p.reverse;
  if (r && r.outcome !== "reached") return `${head} · reply lost at ${r.at} (${OUTCOME_TEXT[r.outcome]})`;
  return `${head} · reached ${f.at}`;
}

interface SimPathState {
  path: SimPath | null;
  show(path: SimPath): void;
  clear(): void;
}

export const useSimPath = create<SimPathState>((set) => ({
  path: null,
  show: (path) => set({ path }),
  clear: () => set({ path: null }),
}));

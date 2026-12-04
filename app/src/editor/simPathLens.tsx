/** The path of the latest simulated ping/traceroute, drawn over the canvas:
 *  which links it crossed each way, where and why it failed, and a chip to
 *  dismiss it. Worked out once per path here, so links and nodes only look
 *  up their own part. */

import { useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { describePath, OUTCOME_TEXT, useSimPath, type SimHop, type SimPath } from "../lib/simPath";
import { useTopology, type OnopsLink, type OnopsNode } from "./topologyStore";
import "./simPath.css";

export interface EdgePath {
  /** The forward path, or the reply's way back where it differs. */
  dir: "forward" | "return";
  /** Whether traffic crosses the link from its source end to its target. */
  flow: "st" | "ts";
}

interface PathView {
  links: Record<string, EdgePath>;
  /** Node id → why the path stopped there. */
  badges: Record<string, string>;
}

const EMPTY: PathView = { links: {}, badges: {} };
const usePathView = create<PathView>(() => EMPTY);

/** Which way (if any) one hop crosses a link. A hop through an unmanaged
 *  switch crosses two links, each with the switch at one end. */
function hopFlow(hop: SimHop, l: OnopsLink, nameOf: (id: string) => string, isBridge: (id: string) => boolean) {
  const s = { name: nameOf(l.source), iface: l.source_interface };
  const t = { name: nameOf(l.target), iface: l.target_interface };
  const isFrom = (e: typeof s) => e.name === hop.from && e.iface === hop.from_iface;
  const isTo = (e: typeof s) => e.name === hop.to && e.iface === hop.to_iface;
  if (isFrom(s) && (isTo(t) || isBridge(l.target))) return "st";
  if (isFrom(t) && (isTo(s) || isBridge(l.source))) return "ts";
  if (isTo(t) && isBridge(l.source)) return "st";
  if (isTo(s) && isBridge(l.target)) return "ts";
  return null;
}

export function viewFor(path: SimPath, nodes: OnopsNode[], links: OnopsLink[]): PathView {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nameOf = (id: string) => byId.get(id)?.name ?? "";
  // A Node with no Device config passes traffic along (an unmanaged switch).
  const isBridge = (id: string) => !!byId.get(id) && !byId.get(id)!.netops;
  const out: PathView = { links: {}, badges: {} };
  const mark = (hops: SimHop[], dir: EdgePath["dir"]) => {
    for (const hop of hops) {
      for (const l of links) {
        const flow = hopFlow(hop, l, nameOf, isBridge);
        if (flow && !out.links[l.id]) out.links[l.id] = { dir, flow };
      }
    }
  };
  mark(path.forward.hops, "forward");
  if (path.reverse) mark(path.reverse.hops, "return");

  const idOf = (name: string | null) => nodes.find((n) => n.name === name)?.id;
  const badge = (name: string | null, text: string) => {
    const id = idOf(name);
    if (id) out.badges[id] = out.badges[id] ? `${out.badges[id]}; ${text}` : text;
  };
  const f = path.forward;
  if (f.outcome === "left_simulation") badge(f.outside, OUTCOME_TEXT.left_simulation);
  else if (f.outcome !== "reached") badge(f.at, OUTCOME_TEXT[f.outcome]);
  const r = path.reverse;
  if (r && r.outcome !== "reached") badge(r.at, `reply: ${OUTCOME_TEXT[r.outcome]}`);
  return out;
}

/** What makes a drawn path stale: Links and Device configs, not positions. */
function fingerprint(nodes: OnopsNode[], links: OnopsLink[]): string {
  return [
    ...nodes.map((n) => `${n.id}|${n.name}|${JSON.stringify(n.netops ?? null)}`),
    ...links.map((l) => `${l.id}|${l.source}|${l.source_interface}|${l.target}|${l.target_interface}`),
  ].join("\n");
}

/** Keeps the path view in step with the shown path and clears a path the
 *  Topology has moved on from; shows the dismissable chip. */
export function SimPathOverlay() {
  const path = useSimPath((s) => s.path);
  const clear = useSimPath((s) => s.clear);
  // Only react to structural topology changes (not 60fps x/y node drags),
  // and skip JSON.stringify fingerprinting altogether when no path is shown.
  const structureVersion = useTopology((s) => s.structureVersion);
  const fp = useMemo(() => {
    void structureVersion;
    if (!path) return "";
    const { nodes, links } = useTopology.getState();
    return fingerprint(nodes, links);
  }, [path, structureVersion]);
  const shown = useRef<{ path: SimPath | null; fp: string }>({ path: null, fp: "" });

  useEffect(() => {
    if (!path) {
      shown.current = { path: null, fp };
      usePathView.setState(EMPTY, true);
    } else if (shown.current.path !== path) {
      shown.current = { path, fp };
      const s = useTopology.getState();
      usePathView.setState(viewFor(path, s.nodes, s.links), true);
    } else if (shown.current.fp !== fp) {
      clear();
    }
  }, [path, fp, clear]);

  if (!path) return null;
  const ok = path.forward.outcome === "reached" && (!path.reverse || path.reverse.outcome === "reached");
  return (
    <div className={`sim-path-chip ${ok ? "ok" : "fail"}`} role="status">
      <span className="sim-path-chip-mark" aria-hidden="true">{ok ? "✓" : "✕"}</span>
      <span>{describePath(path)}</span>
      <button onClick={clear} aria-label="Hide the path" title="Hide the path">
        ✕
      </button>
    </div>
  );
}

export function useEdgeSimPath(id: string): EdgePath | undefined {
  return usePathView((s) => s.links[id]);
}

/** Under a node's name: why the shown path stopped here. */
export function NodeSimPathBadge({ id }: { id: string }) {
  const text = usePathView((s) => s.badges[id]);
  return text ? <div className="sim-path-badge">{text}</div> : null;
}

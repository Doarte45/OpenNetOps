/** What the canvas draws for the active lens, per node and per link. Kept
 *  out of DeviceNode/DeviceEdge so those only gain a couple of lines. */

import { memo, useMemo } from "react";
import { useStateCheck } from "./stateCheckStore";
import { areaColor, HEALTH_COLOR } from "./lensColors";
import { areaLabel } from "./areas";
import { SEVERITY_RANK, type Finding, type Health, type Snapshot } from "./types";

const GLYPH: Partial<Record<Health, string>> = { ok: "✓", warn: "!", err: "✕", unknown: "–" };
const OSPF_FINDING_RE = /^(area|noadj|ospfmtu|ospfstuck|passive|ospfonesided):/;

// Pre-index non-info findings by link id once per snapshot so DeviceEdge renders
// do O(1) lookups instead of scanning & sorting all findings per edge.
const findingsByLinkCache = new WeakMap<Snapshot, Map<string, Finding[]>>();
function findingsForLink(snapshot: Snapshot, linkId: string): Finding[] {
  let index = findingsByLinkCache.get(snapshot);
  if (!index) {
    index = new Map<string, Finding[]>();
    for (const f of snapshot.findings) {
      if (f.severity === "info") continue;
      for (const lid of f.linkIds) {
        let arr = index.get(lid);
        if (!arr) {
          arr = [];
          index.set(lid, arr);
        }
        arr.push(f);
      }
    }
    for (const arr of index.values()) {
      if (arr.length > 1) arr.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
    }
    findingsByLinkCache.set(snapshot, index);
  }
  return index.get(linkId) ?? EMPTY_FINDINGS;
}
const EMPTY_FINDINGS: Finding[] = [];

/** Badge (Health lens) or area ring (OSPF lens), drawn inside the device
 *  symbol box. */
export const NodeLensDecor = memo(function NodeLensDecor({ id }: { id: string }) {
  const lens = useStateCheck((s) => s.lens);
  const health = useStateCheck((s) => s.snapshot?.nodeHealth[id]);
  const areas = useStateCheck((s) => s.snapshot?.ospf?.nodeAreas[id]);
  const allAreas = useStateCheck((s) => s.snapshot?.ospf?.areas);

  if (lens === "health" && health) {
    return (
      <span className={`lens-health-badge ${health}`} aria-label={`State: ${health}`}>
        {GLYPH[health] ?? "✓"}
      </span>
    );
  }
  if (lens === "ospf" && areas && areas.length > 0 && allAreas) {
    const step = 100 / areas.length;
    const stops = areas
      .map((a, i) => `${areaColor(a, allAreas)} ${i * step}% ${(i + 1) * step}%`)
      .join(", ");
    return <span className="lens-ospf-ring" style={{ background: `conic-gradient(from -90deg, ${stops})` }} />;
  }
  return null;
});

/** "ABR" / "ASBR" under the device name in the OSPF lens. */
export const NodeLensTag = memo(function NodeLensTag({ id }: { id: string }) {
  const lens = useStateCheck((s) => s.lens);
  const ospf = useStateCheck((s) => s.snapshot?.ospf);
  if (lens !== "ospf" || !ospf) return null;
  const roles = [ospf.abrs.includes(id) ? "ABR" : "", ospf.asbrs.includes(id) ? "ASBR" : ""].filter(Boolean);
  const extras = ospf.nodeExtras[id] ?? [];
  if (roles.length === 0 && extras.length === 0) return null;
  return (
    <div
      className="lens-node-tag"
      title={extras.map((e) => `${e.iface} · area ${areaLabel(e.area)}${e.ip ? ` · ${e.ip}` : ""}${e.passive ? " · passive" : ""}`).join("\n")}
    >
      {[...roles, extras.map((e) => e.iface).join(" ")].filter(Boolean).join(" · ")}
    </div>
  );
});

export interface EdgeLens {
  stroke?: string;
  strokeWidth?: number;
  dash?: string;
  opacity?: number;
  /** Highlighter bands under the link: one colour, or one per half. */
  bands: { color: string; half?: "source" | "target" }[];
  chip: { text: string; color: string } | null;
  /** Part of the finding selected in the State panel. */
  glow: boolean;
}

const NONE: EdgeLens = { bands: [], chip: null, glow: false };

export function useEdgeLens(id: string): EdgeLens {
  const lens = useStateCheck((s) => s.lens);
  const snapshot = useStateCheck((s) => s.snapshot);
  // Select only the boolean glow for this edge so clicking a finding in
  // StatePanel only re-renders the 1-2 affected edges instead of every edge.
  const glow = useStateCheck((s) => {
    if (!s.snapshot || !s.selectedFindingId || s.lens === "physical") return false;
    return findingsForLink(s.snapshot, id).some((f) => f.id === s.selectedFindingId);
  });

  return useMemo(() => {
    if (!snapshot || lens === "physical") return NONE;
    const findings = findingsForLink(snapshot, id);
    const top = findings[0];

    if (lens === "health") {
      const h = snapshot.linkHealth[id] ?? "unknown";
      return {
        stroke: HEALTH_COLOR[h],
        strokeWidth: h === "ok" ? 2 : 2.5,
        dash: h === "err" ? "7 5" : h === "warn" ? "2 5" : undefined,
        opacity: h === "unknown" ? 0.45 : 1,
        bands: [],
        chip: top?.chip ? { text: top.chip, color: HEALTH_COLOR[top.severity] } : null,
        glow,
      };
    }

    // OSPF lens.
    const ospf = snapshot.ospf;
    const la = ospf?.linkAreas[id];
    if (!ospf || !la || (!la.source && !la.target)) return { ...NONE, opacity: 0.35, glow };
    const color = (a: string) => areaColor(a, ospf.areas);
    const ospfFinding = findings.find((f) => OSPF_FINDING_RE.test(f.id));
    const mismatch = !!la.source && !!la.target && la.source !== la.target;
    const bands: EdgeLens["bands"] = mismatch || !la.source || !la.target
      ? [
          ...(la.source ? [{ color: color(la.source), half: "source" as const }] : []),
          ...(la.target ? [{ color: color(la.target), half: "target" as const }] : []),
        ]
      : [{ color: color(la.source!) }];
    return {
      stroke: ospfFinding?.severity === "err" || mismatch ? "var(--err)" : color(la.source ?? la.target!),
      strokeWidth: 2.5,
      dash: ospfFinding ? "7 5" : undefined,
      bands,
      chip: ospfFinding?.chip ? { text: ospfFinding.chip, color: HEALTH_COLOR[ospfFinding.severity] } : null,
      glow,
    };
  }, [snapshot, lens, id, glow]);
}

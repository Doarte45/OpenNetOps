/** Compact text rendering of a snapshot: what the LLM summary is written
 *  from, and what the agent's check_state tool returns. */

import type { OnopsLink, OnopsNode } from "../editor/topologyStore";
import type { Snapshot } from "./types";

const SEV_LABEL = { err: "ERROR", warn: "WARNING", info: "INFO" } as const;

export function snapshotDigest(snap: Snapshot, nodes: OnopsNode[], links: OnopsLink[]): string {
  const name = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  const out: string[] = [];

  out.push("Devices:");
  for (const d of Object.values(snap.devices)) {
    if (d.status === "skipped") {
      out.push(`- ${d.name} (${d.vendor}): not checked (${d.reason})`);
      continue;
    }
    if (d.status === "failed") {
      out.push(`- ${d.name} (${d.vendor}): unreachable (${d.error})`);
      continue;
    }
    const f = d.facts;
    const role = [
      f.ospf?.routerId ? `router-id ${f.ospf.routerId}` : "",
      snap.ospf?.abrs.includes(d.nodeId) ? "ABR" : "",
      snap.ospf?.asbrs.includes(d.nodeId) ? "ASBR" : "",
      f.ospf ? "" : "no OSPF",
    ]
      .filter(Boolean)
      .join(", ");
    out.push(`- ${d.name} (${d.vendor})${role ? `: ${role}` : ""}`);
    const ifs = f.interfaces
      .filter((i) => i.name !== "lo" || i.addrs.some((a) => !a.startsWith("127.")))
      .map(
        (i) =>
          `${i.name} ${i.addrs.join(",") || "-"} ${i.adminUp === false ? "admin-down" : i.operUp ? "up" : "down"}${i.mtu ? ` mtu ${i.mtu}` : ""}`,
      );
    if (ifs.length) out.push(`  interfaces: ${ifs.join("; ")}`);
    if (f.ospf) {
      const oi = f.ospf.interfaces.map(
        (i) => `${i.name} area ${i.area}${i.state ? ` ${i.state}` : ""}${i.cost !== null ? ` cost ${i.cost}` : ""}${i.passive ? " passive" : ""}`,
      );
      if (oi.length) out.push(`  ospf interfaces: ${oi.join("; ")}`);
      const nb = f.ospf.neighbors.map((n) => `${n.routerId} ${n.state} via ${n.iface ?? "?"}${n.address ? ` (${n.address})` : ""}`);
      out.push(`  ospf neighbors: ${nb.length ? nb.join("; ") : "none"}`);
    }
  }

  out.push("", "Links (from the topology):");
  for (const l of links) {
    out.push(`- ${name(l.source)} ${l.source_interface ?? "?"} <-> ${name(l.target)} ${l.target_interface ?? "?"}`);
  }

  out.push("", "Findings from the automatic checks:");
  if (snap.findings.length === 0) out.push("- none");
  for (const f of snap.findings) out.push(`- [${SEV_LABEL[f.severity]}] ${f.title}. ${f.detail}`);
  return out.join("\n");
}

export const SUMMARY_SYSTEM_PROMPT = [
  "You summarize the state of a network lab for the engineer who owns it.",
  "You get facts collected from each device and the findings of automatic checks.",
  "Write 2 to 4 sentences of plain prose: no headings, no lists. Use **bold** at most once, for the most important problem.",
  "Lead with the overall verdict, then the most important problems and what they break (which areas, routers or prefixes are cut off, what still works and how).",
  "Connect causes when the data supports it. Use device and interface names exactly as given.",
  "Do not invent anything that isn't in the data. Do not suggest commands.",
  "If nothing is wrong, say so in one sentence and name what was verified.",
].join(" ");

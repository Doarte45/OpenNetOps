// The agent's side of making Links: node names in, and what happened out,
// worded for the model. The rules themselves are in lib/linkPlan.ts.

import type { Static } from "typebox";
import { plannedLinks, type LinkOutcome, type LinkRefusal, type LinkRequest } from "../lib/linkPlan";
import { findNodeByName } from "../lib/nodeNames";
import type { OnopsLink, OnopsNode } from "../types/topology";
import type { linkSpecSchema } from "./toolSchemas";

type LinkSpec = Static<typeof linkSpecSchema>;

/** "\n<title>:\n- a\n- b", or "" for no items. */
export function bulletList(title: string, items: string[]): string {
  return items.length ? `\n${title}:\n- ${items.join("\n- ")}` : "";
}

/** `specs` with their node names resolved to ids ("" when unknown). */
export function linkRequests(specs: LinkSpec[], nodes: OnopsNode[]): LinkRequest[] {
  const id = (name: string) => findNodeByName(nodes, name)?.id ?? "";
  return specs.map((spec) => ({ ...spec, source: id(spec.source), target: id(spec.target) }));
}

/** Why a link was refused, worded so the model can correct its call. */
function linkRefusalText(spec: LinkSpec, r: LinkRefusal): string {
  const pair = `${spec.source}<->${spec.target}`;
  switch (r.reason) {
    case "missing":
      return `unknown ${r.end} node: ${spec[r.end]}`;
    case "self":
      return `self-loop not allowed on ${spec.source}`;
    case "annotation":
      return `${pair}: ${r.node.name} is a drawing on the canvas, not a node that can be linked`;
    case "no_free_port":
      return `${pair}: ${r.node.name} has no free ports (all ${r.count} in use)`;
    case "no_such_port":
      return `${pair}: ${r.node.name} has no port ${r.port} (it has ${r.ports.join(", ")})`;
    case "port_in_use":
      return `${pair}: ${r.node.name} ${r.port} is already in use`;
  }
}

/** The links made for `specs`, and as text for the model: which were skipped
 *  and why, and which got another port than asked for (it was in use). */
export function linkReport(specs: LinkSpec[], outcomes: LinkOutcome[]): { links: OnopsLink[]; notes: string } {
  const skipped: string[] = [];
  const moved: string[] = [];
  outcomes.forEach((o, i) => {
    const spec = specs[i];
    if (!o.ok) {
      skipped.push(linkRefusalText(spec, o));
      return;
    }
    for (const end of ["source", "target"] as const) {
      const asked = spec[`${end}_interface`];
      const got = o.link[`${end}_interface`];
      if (asked && asked !== got) moved.push(`${spec[end]} ${asked} is already in use: used ${got} instead`);
    }
  });
  return {
    links: plannedLinks(outcomes),
    notes: bulletList("Skipped links", skipped) + bulletList("Changed ports", moved),
  };
}

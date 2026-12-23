/** The rules for new Links: what may be joined, and the port each end gets. */

import type { OnopsLink, OnopsNode } from "../types/topology";
import { newId } from "./id";
import { nextPort } from "./interfaces";

/** A Link to make. Ends are node ids; an interface left out is chosen. */
export type LinkRequest = Omit<OnopsLink, "id" | "source_port" | "target_port" | "gns3_link_id">;

export type LinkRefusal =
  | { reason: "missing"; end: "source" | "target" }
  | { reason: "self" }
  /** One end is a shape or text, not something a Link can join. */
  | { reason: "annotation"; node: OnopsNode }
  | { reason: "no_free_port"; node: OnopsNode; count: number }
  | { reason: "no_such_port"; node: OnopsNode; port: string; ports: string[] }
  | { reason: "port_in_use"; node: OnopsNode; port: string };

export type LinkOutcome = { ok: true; link: OnopsLink } | ({ ok: false } & LinkRefusal);

/** A canvas node that lives (or should live) in the GNS3 project. */
export function isGns3Managed(n: OnopsNode): boolean {
  return !n.shape && !!n.gns3 && (!!n.gns3.node_id || !!n.gns3.template_id);
}

/** Interfaces of a node that `links` already name. */
export function usedInterfaces(nodeId: string, links: readonly OnopsLink[], exceptLinkId?: string): string[] {
  const out: string[] = [];
  for (const l of links) {
    if (l.id === exceptLinkId) continue;
    if (l.source === nodeId && l.source_interface) out.push(l.source_interface);
    if (l.target === nodeId && l.target_interface) out.push(l.target_interface);
  }
  return out;
}

type PortChoice = { port?: string } | LinkRefusal;

/** A GNS3 node has the real ports the server listed: only a free one of those
 *  will do. One still being created has none yet, so its port may stay
 *  undefined; the GNS3 sync picks it then. */
function gns3Port(node: OnopsNode, requested: string | undefined, used: string[]): PortChoice {
  const ports = (node.gns3?.ports ?? []).map((p) => p.name);
  if (ports.length === 0) return { port: requested };
  if (requested) {
    if (!ports.includes(requested)) return { reason: "no_such_port", node, port: requested, ports };
    if (used.includes(requested)) return { reason: "port_in_use", node, port: requested };
    return { port: requested };
  }
  const port = ports.find((p) => !used.includes(p));
  return port ? { port } : { reason: "no_free_port", node, count: ports.length };
}

/** Any other node has as many ports as asked for, named the way its OS does.
 *  One already in use is swapped for the next free one. */
function vendorPort(node: OnopsNode, requested: string | undefined, used: string[]): PortChoice {
  return { port: requested && !used.includes(requested) ? requested : nextPort(node.netops, used) };
}

function choosePort(node: OnopsNode, requested: string | undefined, links: readonly OnopsLink[]): PortChoice {
  const used = usedInterfaces(node.id, links);
  // In GNS3 but with no port list (an old import): name it by its OS.
  const listed = isGns3Managed(node) && (!!node.gns3?.ports?.length || !node.gns3?.node_id);
  return listed ? gns3Port(node, requested, used) : vendorPort(node, requested, used);
}

function planLink(
  request: LinkRequest,
  nodeById: ReadonlyMap<string, OnopsNode>,
  links: readonly OnopsLink[],
): LinkOutcome {
  const source = nodeById.get(request.source);
  const target = nodeById.get(request.target);
  if (!source) return { ok: false, reason: "missing", end: "source" };
  if (!target) return { ok: false, reason: "missing", end: "target" };
  if (source === target) return { ok: false, reason: "self" };
  const annotation = [source, target].find((n) => n.shape);
  if (annotation) return { ok: false, reason: "annotation", node: annotation };
  const a = choosePort(source, request.source_interface, links);
  if ("reason" in a) return { ok: false, ...a };
  const b = choosePort(target, request.target_interface, links);
  if ("reason" in b) return { ok: false, ...b };
  return { ok: true, link: { ...request, id: newId(), source_interface: a.port, target_interface: b.port } };
}

/** Plan `requests` in order on a Topology of `nodes` and `links`, each one
 *  seeing the ports the ones before it took. One outcome per request. */
export function planLinks(
  requests: readonly LinkRequest[],
  nodes: readonly OnopsNode[],
  links: readonly OnopsLink[],
): LinkOutcome[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const all = [...links];
  return requests.map((request) => {
    const outcome = planLink(request, nodeById, all);
    if (outcome.ok) all.push(outcome.link);
    return outcome;
  });
}

/** The Links that `outcomes` made. */
export function plannedLinks(outcomes: readonly LinkOutcome[]): OnopsLink[] {
  return outcomes.flatMap((o) => (o.ok ? [o.link] : []));
}

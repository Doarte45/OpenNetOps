import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Static, TSchema } from "typebox";
import { Type } from "typebox";
import type { Batch, SidecarClient } from "../lib/sidecar";
import {
  genId,
  type OnopsLink,
  type OnopsNode,
  type TopologyState,
} from "../editor/topologyStore";
import { DEVICE_BOX, PLACEABLE_KINDS, kindInfo, templateFitsKind, templatesForKind } from "../lib/kinds";
import {
  centroidOf,
  layoutNodes,
  layoutWithHints,
  scaleHints,
  separate,
  type LayoutDirection,
  type PositionHint,
} from "../editor/autoLayout";
import {
  isGns3Managed,
  planLinks,
  plannedLinks,
  type LinkOutcome,
  type LinkRefusal,
  type LinkRequest,
} from "../lib/linkPlan";
import { findNodeByName, firstDuplicateName, type RenameOutcome } from "../lib/nodeNames";
import { useRuntimeStatus } from "./runtimeStatusStore";
import type { OperationRunner } from "./operationRunner";
import { formatTopology, type TopologyView } from "./topologyView";
import { useGns3 } from "../gns3/gns3Store";
import { flushGns3, getGns3Templates, nodeFromTemplate } from "../gns3/gns3Sync";
import type { Gns3Template } from "../lib/sidecar";
import { runStateCheck, useStateCheck } from "../stateCheck/stateCheckStore";
import { snapshotDigest } from "../stateCheck/digest";
import { canSimulate, simulationRefusal } from "../lib/simulation";
import {
  positionSchema,
  linkSpecSchema,
  layoutDirSchema,
  addLinksParams,
  removeItemsParams,
  updateNodeParams,
  relayoutParams,
  arrangeNodesParams,
} from "./toolSchemas";

export type ApprovalDecision = "approve" | "reject";

/** Structured before/after summary rendered by the topology approval bubble. */
export interface TopologyChangeSummary {
  /** Human title, e.g. "Replace entire topology". */
  title: string;
  before: { nodes: number; links: number };
  after: { nodes: number; links: number };
  /** Names of nodes that will be removed (includes replaced-away nodes). */
  removedNodes: string[];
  /** Labels like "r1 ↔ r2" for links removed explicitly or via a removed node. */
  removedLinks: string[];
  addedNodes: string[];
  addedLinks: string[];
  /** Extra context, e.g. "Positions of all 12 node(s) will be recalculated." */
  note?: string;
}

export type ApprovalRequest =
  | { kind: "commands"; batches: Batch[] }
  | {
      kind: "topology";
      tool: "generate_topology" | "add_nodes" | "remove_items" | "relayout" | "arrange_nodes";
      summary: TopologyChangeSummary;
    };

export type ApprovalHandler = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export type { DeviceSummary, LinkSummary, TopologyView } from "./topologyView";

interface BuildToolsOptions {
  sidecar: SidecarClient;
  /** Every Operation (run_commands, check_state) goes through it; it owns the
   *  Vault unlock and the Approval of config Batches. */
  runner: OperationRunner;
  getTopology: () => TopologyView;
  /** Access the editor's Zustand store. Each call reads fresh state. */
  getStore: () => TopologyState;
  /** Approval of agent edits to the Topology. */
  requestApproval: ApprovalHandler;
  /** Latest natural-language user request, used to label operation-history
   *  records. Optional — falls back to a generic label when unavailable. */
  getRequestContext?: () => string;
}

const runCommandsParams = Type.Object({
  batches: Type.Array(
    Type.Object({
      device: Type.String({ description: "Device name from the topology" }),
      mode: Type.Union([Type.Literal("show"), Type.Literal("config")]),
      commands: Type.Array(Type.String(), { minItems: 1 }),
    }),
    { minItems: 1 },
  ),
});

const listDevicesParams = Type.Object({});

const checkStateParams = Type.Object({
  refresh: Type.Optional(
    Type.Boolean({
      description:
        "Re-run even if a check from the last 10 minutes exists. Use after changing config, to verify a fix.",
    }),
  ),
});

/** A check this recent is reused unless the agent asks for a refresh. */
const STATE_CHECK_REUSE_MS = 10 * 60 * 1000;

/** `details` of a check_state result, read by the chat card. */
export interface StateCheckDetails {
  stateCheck: true;
  at: number;
  devices: number;
  reused: boolean;
  findings: { id: string; severity: "err" | "warn" | "info"; title: string; nodeIds: string[] }[];
}

// One literal per palette kind; typed as a plain string since the list is built at runtime.
const kindSchema = Type.Unsafe<string>(
  Type.Union(
    PLACEABLE_KINDS.map((s) => Type.Literal(s.kind)),
    { description: "Device kind. One of: " + PLACEABLE_KINDS.map((s) => s.kind).join(", ") },
  ),
);

const nodeSpecSchema = Type.Object({
  name: Type.String({ description: "Unique node name (e.g. 'spine-1', 'core-r1')" }),
  kind: kindSchema,
  vendor: Type.Optional(Type.String({ description: "Vendor id (e.g. 'vyos', 'cisco_ios', 'arista_eos'; 'vpcs' for a GNS3 Virtual PC on a computer). Defaults from kind: a simulated VyOS router or VPCS computer; switch and cloud default to unmanaged (no vendor)." })),
  simulated: Type.Optional(
    Type.Boolean({ description: "Whether the Simulator answers its commands (VyOS, Cisco IOS and VPCS only). Defaults to true for those, outside GNS3." }),
  ),
  mgmt_ip: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String())),
  gns3_template: Type.Optional(
    Type.String({
      description:
        "GNS3-linked topologies only: name of the GNS3 template to create the node from " +
        "(list_devices lists them). Defaults to one matching the vendor and kind.",
    }),
  ),
});

const generateNodeSpecSchema = Type.Object({
  ...nodeSpecSchema.properties,
  position: Type.Optional(positionSchema),
});

const generateTopologyParams = Type.Object({
  name: Type.Optional(Type.String({ description: "Project name. If omitted, keeps the current name." })),
  nodes: Type.Array(generateNodeSpecSchema, { minItems: 1 }),
  links: Type.Array(linkSpecSchema),
  layout: layoutDirSchema,
});

const addNodesParams = Type.Object({
  nodes: Type.Array(nodeSpecSchema, { minItems: 1 }),
  links: Type.Optional(Type.Array(linkSpecSchema)),
  layout: layoutDirSchema,
});

type NodeSpec = Static<typeof nodeSpecSchema>;
type LinkSpec = Static<typeof linkSpecSchema>;

function buildNode(spec: NodeSpec): OnopsNode {
  const sym = kindInfo(spec.kind);
  const nodeType = sym?.nodeType ?? "router";
  const vendor = spec.vendor ?? sym?.defaultVendor;
  const simulated = (spec.simulated ?? true) && canSimulate(vendor ?? undefined);
  return {
    id: genId(),
    name: spec.name,
    kind: spec.kind,
    node_type: nodeType,
    x: 0,
    y: 0,
    // No vendor: an unmanaged node (a plain switch, hub, cloud or NAT).
    netops: vendor
      ? {
          vendor,
          mgmt_ip: spec.mgmt_ip ?? "",
          ...(simulated ? { simulated: true } : {}),
          ...(spec.tags ? { tags: spec.tags } : {}),
        }
      : undefined,
  };
}

function refuseDuplicateNames(specs: NodeSpec[]): void {
  const duplicate = firstDuplicateName(specs.map((s) => s.name));
  if (duplicate !== undefined) {
    throw new Error(`duplicate node name in request: ${duplicate} (names are compared ignoring case)`);
  }
}

function renameRefusalText(name: string, r: Extract<RenameOutcome, { ok: false }>): string {
  switch (r.reason) {
    case "missing":
      return `unknown node: ${name}`;
    case "empty":
      return "new_name can't be empty";
    case "taken":
      return `a node named ${r.by} already exists`;
  }
}

/** `specs` with their node names resolved to ids ("" when unknown). */
function linkRequests(specs: LinkSpec[], nodes: OnopsNode[]): LinkRequest[] {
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

/** The links made for `specs`, plus why any were skipped. */
function linkReport(specs: LinkSpec[], outcomes: LinkOutcome[]): { links: OnopsLink[]; errors: string[] } {
  const errors = outcomes.flatMap((o, i) => (o.ok ? [] : [linkRefusalText(specs[i], o)]));
  return { links: plannedLinks(outcomes), errors };
}

/** Whether edits go to a GNS3 project, and whether it can be reached now. */
function gns3Target(store: TopologyState): { linked: boolean; live: boolean } {
  return { linked: !!store.gns3Link, live: !!store.gns3Link && useGns3.getState().live };
}

/** Push the canvas edits just made to GNS3 and describe what it refused. */
async function gns3Outcome(store: TopologyState): Promise<string> {
  if (!store.gns3Link) return "";
  if (!useGns3.getState().live) {
    return "\nGNS3: not connected — these changes are on the canvas and will be pushed when it reconnects.";
  }
  const problems = await flushGns3();
  return problems.length
    ? `\nGNS3 refused or changed some of it (the rest went through):\n- ${problems.join("\n- ")}`
    : "\nApplied in the GNS3 project.";
}

function pickTemplate(
  templates: Gns3Template[],
  spec: NodeSpec,
): { template?: Gns3Template; error?: string } {
  if (spec.gns3_template) {
    const want = spec.gns3_template.toLowerCase();
    const t =
      templates.find((x) => x.name.toLowerCase() === want) ??
      templates.find((x) => x.name.toLowerCase().includes(want));
    return t ? { template: t } : { error: `no GNS3 template named ${spec.gns3_template}` };
  }
  const fitting = templatesForKind(templates, spec.kind);
  const byVendor = spec.vendor ? templates.filter((t) => t.vendor === spec.vendor) : [];
  const t =
    byVendor.find((x) => templateFitsKind(x, spec.kind)) ?? byVendor[0] ?? (spec.vendor ? undefined : fitting[0]);
  return t
    ? { template: t }
    : {
        error:
          `no GNS3 template for ${spec.vendor ?? spec.kind}; pass gns3_template ` +
          `(available: ${templates.map((x) => x.name).join(", ")})`,
      };
}

/** "\n<title>:\n- a\n- b", or "" for no items. */
function bulletList(title: string, items: string[]): string {
  return items.length ? `\n${title}:\n- ${items.join("\n- ")}` : "";
}

/** A plain-text tool result. */
function textResult<T = null>(text: string, details: T = null as T): AgentToolResult<T> {
  return { content: [{ type: "text", text }], details };
}

/** "r1 ↔ r2" label for approval summaries; falls back to raw ids. */
function linkLabel(l: OnopsLink, nodes: OnopsNode[]): string {
  const name = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  return `${name(l.source)} ↔ ${name(l.target)}`;
}

const REJECTED_TOPOLOGY_CHANGE =
  "User rejected the topology change. The diagram was not modified.";

/** `details` of a tool result the user rejected at the approval prompt. */
export interface RejectedDetails {
  rejected: true;
}

/** True for the details of a rejected tool result. agent.ts ends the run on
 *  these, and ChatPanel renders them as a rejection instead of output. */
export function isRejected(details: unknown): details is RejectedDetails {
  return (
    !!details && typeof details === "object" && (details as { rejected?: unknown }).rejected === true
  );
}

/** Result for a change the user rejected. Returned rather than thrown, so the
 *  model gets a plain answer instead of a tool error. `terminate` ends the run
 *  when every call in the batch was rejected; finishTurn in agent.ts
 *  covers batches where another tool ran alongside. Either way the model gets
 *  no further turn to retry or argue. */
export function rejectedResult(text: string): AgentToolResult<RejectedDetails> {
  return { ...textResult(text, { rejected: true as const }), terminate: true };
}

/** `current` with only x/y taken from `positioned` (matched by id); nodes
 *  missing from `positioned` keep their place. */
export function mergePositions(current: OnopsNode[], positioned: OnopsNode[]): OnopsNode[] {
  const pos = new Map(positioned.map((n) => [n.id, n]));
  return current.map((n) => {
    const p = pos.get(n.id);
    return p && (p.x !== n.x || p.y !== n.y) ? { ...n, x: p.x, y: p.y } : n;
  });
}

/** Where arrange_nodes puts the listed nodes: `arranged` is `nodes` with the
 *  listed ones moved (the group keeps its centroid, scaled and de-overlapped);
 *  names not on the canvas are in `missing`. When none are found, nothing
 *  moves (`moving` is empty). */
export function arrangeNodePositions(
  nodes: OnopsNode[],
  positions: readonly { name: string; x: number; y: number }[],
): { arranged: OnopsNode[]; moving: OnopsNode[]; missing: string[] } {
  const hints = new Map<string, PositionHint>();
  const missing: string[] = [];
  for (const p of positions) {
    const id = findNodeByName(nodes, p.name)?.id;
    if (id) hints.set(id, { x: p.x, y: p.y });
    else missing.push(p.name);
  }
  if (hints.size === 0) return { arranged: nodes, moving: [], missing };

  const centre = (n: OnopsNode) => ({ x: n.x + DEVICE_BOX / 2, y: n.y + DEVICE_BOX / 2 });
  const moving = nodes.filter((n) => hints.has(n.id));
  const scaled = scaleHints(hints);
  separate(scaled, new Set(scaled.keys()));
  // Keep the group's centroid where it is now.
  let cx = 0, cy = 0, sx = 0, sy = 0;
  for (const n of moving) {
    const c = centre(n);
    const s = scaled.get(n.id)!;
    cx += c.x; cy += c.y; sx += s.x; sy += s.y;
  }
  const dx = (cx - sx) / moving.length, dy = (cy - sy) / moving.length;
  const all = new Map<string, PositionHint>();
  for (const n of nodes) {
    if (n.shape) continue;
    const s = scaled.get(n.id);
    all.set(n.id, s ? { x: s.x + dx, y: s.y + dy } : centre(n));
  }
  // Clear the nodes that stayed put without moving them.
  separate(all, new Set(hints.keys()));
  const arranged = nodes.map((n) => {
    const c = hints.has(n.id) ? all.get(n.id) : undefined;
    return c ? { ...n, x: c.x - DEVICE_BOX / 2, y: c.y - DEVICE_BOX / 2 } : n;
  });
  return { arranged, moving, missing };
}

type TopologyTool = Extract<ApprovalRequest, { kind: "topology" }>["tool"];

export function buildTools(opts: BuildToolsOptions): AgentTool<TSchema>[] {
  /** Ask the user to approve a topology change. Counts default to the current
   *  ones and the lists to empty. False when rejected or the run was stopped. */
  async function approve(
    tool: TopologyTool,
    summary: Partial<TopologyChangeSummary> & { title: string },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const { nodes, links } = opts.getStore();
    const counts = { nodes: nodes.length, links: links.length };
    const decision = await opts.requestApproval({
      kind: "topology",
      tool,
      summary: { before: counts, after: counts, removedNodes: [], removedLinks: [], addedNodes: [], addedLinks: [], ...summary },
    });
    return decision === "approve" && !signal?.aborted;
  }

  const runCommands: AgentTool<typeof runCommandsParams> = {
    name: "run_commands",
    // Gated on a user decision: only one approval can be on screen at a time.
    executionMode: "sequential",
    label: "Run commands on devices",
    description:
      "Run one or more command batches on network devices over SSH. " +
      "Multiple batches run in parallel. " +
      "Use mode='show' for read-only commands and mode='config' for changes " +
      "(config-mode batches will be shown to the user for approval before execution). " +
      "Do NOT write Python scripts — emit command batches with this tool instead.",
    parameters: runCommandsParams,
    execute: async (_toolCallId, params: Static<typeof runCommandsParams>, signal) => {
      const outcome = await opts.runner.run({
        source: "agent",
        request: opts.getRequestContext?.() || "Agent run_commands",
        batches: params.batches as Batch[],
        signal,
        unlockContext: (targets) => `The agent wants to run commands on real device(s): ${targets.join(", ")}.`,
      });
      switch (outcome.status) {
        case "declined":
          return textResult(outcome.text);
        case "rejected":
          return rejectedResult(outcome.text);
      }
      // The sidecar itself failed: surface it as a tool error.
      if (outcome.error !== undefined) throw new Error(outcome.error);
      return textResult(outcome.text, outcome.batches);
    },
  };

  const listDevices: AgentTool<typeof listDevicesParams> = {
    name: "list_devices",
    label: "List devices in the topology",
    description:
      "Returns the configured devices the harness can reach, plus the links " +
      "between them with per-end interface names (so you know what each port " +
      "is called on each OS).",
    parameters: listDevicesParams,
    execute: async () => {
      const topo = opts.getTopology();
      const status = useRuntimeStatus.getState();
      for (const name of topo.selected_devices) status.setStatus(name, "referenced");
      const extra: string[] = [];
      const store = opts.getStore();
      if (store.gns3Link) {
        const { live } = gns3Target(store);
        extra.push(
          `This topology is the GNS3 project "${store.gns3Link.project_name ?? store.gns3Link.project_id}"` +
            (live ? "; edits are made there too." : " (GNS3 server not connected right now)."),
        );
        const portLines = store.nodes
          .filter((n) => isGns3Managed(n) && n.gns3?.ports?.length)
          .map((n) => {
            const used = store.links.filter((l) => l.source === n.id || l.target === n.id).length;
            return `${n.name} ${used}/${n.gns3!.ports!.length}`;
          });
        if (portLines.length) extra.push(`Ports in use: ${portLines.join(", ")}`);
        if (live) {
          try {
            const templates = await getGns3Templates();
            extra.push(
              "GNS3 templates for add_nodes: " +
                templates
                  .map((t) => `${t.name} (${t.vendor ?? (t.builtin ? "built-in" : "unknown OS")}, ${t.kind})`)
                  .join("; "),
            );
          } catch {
            /* listing still useful without them */
          }
        }
      }
      return textResult(formatTopology(topo, extra), topo);
    },
  };

  const generateTopology: AgentTool<typeof generateTopologyParams> = {
    name: "generate_topology",
    // Gated on a user decision: only one approval can be on screen at a time.
    executionMode: "sequential",
    label: "Generate a topology",
    description:
      "Replace the current topology with a freshly generated one. Use when the user asks for a topology " +
      "from scratch (e.g. 'build a 2-spine 4-leaf fabric'). Reference nodes by name, never by id. " +
      "Positions are computed automatically, so normally omit `position`. When recreating a diagram " +
      "from an image, give every node a `position` copied from the image so the canvas keeps its shape " +
      "(a triangle stays a triangle). " +
      "Interface names are auto-assigned per the target node's vendor convention if you omit them.",
    parameters: generateTopologyParams,
    execute: async (_id, params: Static<typeof generateTopologyParams>, signal) => {
      const store = opts.getStore();
      if (store.gns3Link) {
        throw new Error(
          "This topology is linked to a GNS3 project, and generate_topology would replace (and " +
            "delete) all of it. Use add_nodes, add_links and remove_items instead.",
        );
      }
      refuseDuplicateNames(params.nodes);
      const newNodes = params.nodes.map(buildNode);
      const { links: newLinks, errors } = linkReport(
        params.links,
        planLinks(linkRequests(params.links, newNodes), newNodes, []),
      );
      const hints = new Map<string, PositionHint>();
      params.nodes.forEach((ns, i) => {
        if (ns.position) hints.set(newNodes[i].id, ns.position);
      });
      const laidOut = layoutWithHints(newNodes, newLinks, hints, { direction: params.layout ?? "LR" });
      const canvasEmpty = store.nodes.length === 0 && store.links.length === 0;
      const approved =
        canvasEmpty ||
        (await approve(
          "generate_topology",
          {
            title: "Replace entire topology",
            after: { nodes: laidOut.length, links: newLinks.length },
            removedNodes: store.nodes.map((n) => n.name),
            removedLinks: store.links.map((l) => linkLabel(l, store.nodes)),
            addedNodes: laidOut.map((n) => n.name),
            addedLinks: newLinks.map((l) => linkLabel(l, laidOut)),
          },
          signal,
        ));
      if (!approved) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      store.replaceTopology(laidOut, newLinks, params.name);
      return textResult(
        `Generated ${laidOut.length} node(s) and ${newLinks.length} link(s).` + bulletList("Skipped links", errors),
      );
    },
  };

  const addNodes: AgentTool<typeof addNodesParams> = {
    name: "add_nodes",
    // May ask for approval (GNS3-linked topologies): one on screen at a time.
    executionMode: "sequential",
    label: "Add nodes (and optional links) to the topology",
    description:
      "Add new nodes to the existing topology, optionally with new links. Existing nodes do NOT move. " +
      "Newly added nodes are laid out automatically and anchored near the existing topology's centroid. " +
      "Reference link endpoints by node name (new or existing).",
    parameters: addNodesParams,
    execute: async (_id, params: Static<typeof addNodesParams>, signal) => {
      const store = opts.getStore();
      const existing = store.nodes;
      for (const ns of params.nodes) {
        if (findNodeByName(existing, ns.name)) {
          throw new Error(`node name already exists: ${ns.name}`);
        }
      }
      refuseDuplicateNames(params.nodes);
      const gns3 = gns3Target(store);
      const skipped: string[] = [];
      let newNodes: OnopsNode[];
      if (gns3.linked) {
        if (!gns3.live) {
          throw new Error(
            "This topology is a GNS3 project and its server isn't connected, so nodes can't be " +
              "created there now. Ask the user to reconnect (File → Open from GNS3 server…).",
          );
        }
        const templates = await getGns3Templates();
        newNodes = [];
        for (const spec of params.nodes) {
          const { template, error } = pickTemplate(templates, spec);
          if (!template) {
            skipped.push(`${spec.name}: ${error}`);
            continue;
          }
          const n = nodeFromTemplate(template, { id: genId(), name: spec.name, kind: spec.kind, x: 0, y: 0 });
          if (n.netops) {
            if (spec.mgmt_ip) n.netops.mgmt_ip = spec.mgmt_ip;
            if (spec.tags) n.netops.tags = spec.tags;
          }
          newNodes.push(n);
        }
        if (newNodes.length === 0) {
          throw new Error(`No nodes added:\n- ${skipped.join("\n- ")}`);
        }
      } else {
        newNodes = params.nodes.map(buildNode);
      }
      const allNodes = [...existing, ...newNodes];

      const linkSpecs = params.links ?? [];
      const { links: newLinks, errors } = linkReport(
        linkSpecs,
        planLinks(linkRequests(linkSpecs, allNodes), allNodes, store.links),
      );

      // Lay out: keep existing fixed, place new nodes near existing centroid.
      const anchor = centroidOf(existing) ?? { x: 0, y: 0 };
      const fixedIds = new Set(existing.map((n) => n.id));
      const allLinks = [...store.links, ...newLinks];
      const laidOutAll = layoutNodes(allNodes, allLinks, {
        direction: params.layout ?? "LR",
        anchor,
        fixedIds,
      });
      const laidOutNew = laidOutAll.filter((n) => !fixedIds.has(n.id));

      // On a GNS3 project these become real VMs/containers: ask first.
      const approved =
        !gns3.linked ||
        (await approve(
          "add_nodes",
          {
            title: "Add nodes to the GNS3 project",
            after: { nodes: store.nodes.length + laidOutNew.length, links: store.links.length + newLinks.length },
            addedNodes: laidOutNew.map((n) => `${n.name} (${n.gns3?.template_name ?? "?"})`),
            addedLinks: newLinks.map((l) => linkLabel(l, allNodes)),
            note: "They're created in GNS3, stopped and unconfigured.",
          },
          signal,
        ));
      if (!approved) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      store.addNodesAndLinks(laidOutNew, newLinks);
      return textResult(
        `Added ${laidOutNew.length} node(s) and ${newLinks.length} link(s).` +
          bulletList("Skipped nodes", skipped) +
          bulletList("Skipped links", errors) +
          (await gns3Outcome(opts.getStore())),
      );
    },
  };

  const addLinks: AgentTool<typeof addLinksParams> = {
    name: "add_links",
    label: "Add links between existing nodes",
    description: "Add links between nodes that already exist in the topology. Reference endpoints by name.",
    parameters: addLinksParams,
    execute: async (_id, params: Static<typeof addLinksParams>) => {
      const store = opts.getStore();
      const outcomes = store.connect(linkRequests(params.links, store.nodes));
      const { links: newLinks, errors } = linkReport(params.links, outcomes);
      const outcome = newLinks.length ? await gns3Outcome(opts.getStore()) : "";
      return textResult(`Added ${newLinks.length} link(s).` + bulletList("Skipped", errors) + outcome);
    },
  };

  const removeItems: AgentTool<typeof removeItemsParams> = {
    name: "remove_items",
    // Gated on a user decision: only one approval can be on screen at a time.
    executionMode: "sequential",
    label: "Remove nodes and/or links",
    description:
      "Remove nodes (by name) and/or links (by endpoint pair) from the topology. " +
      "Removing a node also removes its incident links.",
    parameters: removeItemsParams,
    execute: async (_id, params: Static<typeof removeItemsParams>, signal) => {
      const store = opts.getStore();
      const nodeNames = params.nodes ?? [];
      const linkPairs = params.links ?? [];

      const nodeIdsToRemove = new Set<string>();
      const missing: string[] = [];
      for (const name of nodeNames) {
        const id = findNodeByName(store.nodes, name)?.id;
        if (id) nodeIdsToRemove.add(id);
        else missing.push(name);
      }

      const linkIdsToRemove = new Set<string>();
      const unmatchedLinks: string[] = [];
      for (const lp of linkPairs) {
        const a = findNodeByName(store.nodes, lp.source)?.id;
        const b = findNodeByName(store.nodes, lp.target)?.id;
        if (!a || !b) {
          unmatchedLinks.push(`${lp.source}<->${lp.target}`);
          continue;
        }
        const matches = store.links.filter(
          (l) => (l.source === a && l.target === b) || (l.source === b && l.target === a),
        );
        if (matches.length === 0) unmatchedLinks.push(`${lp.source}<->${lp.target}`);
        for (const m of matches) linkIdsToRemove.add(m.id);
      }

      if (nodeIdsToRemove.size > 0 || linkIdsToRemove.size > 0) {
        // Full blast radius: explicitly targeted links plus links incident
        // to a removed node.
        const goneLinks = store.links.filter(
          (l) =>
            linkIdsToRemove.has(l.id) ||
            nodeIdsToRemove.has(l.source) ||
            nodeIdsToRemove.has(l.target),
        );
        const approved = await approve(
          "remove_items",
          {
            title: "Remove items",
            after: { nodes: store.nodes.length - nodeIdsToRemove.size, links: store.links.length - goneLinks.length },
            removedNodes: store.nodes.filter((n) => nodeIdsToRemove.has(n.id)).map((n) => n.name),
            removedLinks: goneLinks.map((l) => linkLabel(l, store.nodes)),
            ...(store.gns3Link && nodeIdsToRemove.size > 0
              ? { note: "Removed nodes are deleted from the GNS3 project, disks included." }
              : {}),
          },
          signal,
        );
        if (!approved) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
        store.removeNodesAndLinks([...nodeIdsToRemove], [...linkIdsToRemove]);
      }

      const parts: string[] = [
        `Removed ${nodeIdsToRemove.size} node(s) and ${linkIdsToRemove.size} link(s).` +
          (nodeIdsToRemove.size || linkIdsToRemove.size ? await gns3Outcome(opts.getStore()) : ""),
      ];
      if (missing.length) parts.push(`Unknown node(s): ${missing.join(", ")}`);
      if (unmatchedLinks.length) parts.push(`No matching link(s): ${unmatchedLinks.join(", ")}`);
      return textResult(parts.join("\n"));
    },
  };

  const updateNode: AgentTool<typeof updateNodeParams> = {
    name: "update_node",
    label: "Update a node's name, vendor, mgmt_ip, or tags",
    description:
      "Update one node's properties. Use this to rename a node, change its vendor, " +
      "set its management IP, or replace its tags. Reference the node by current name.",
    parameters: updateNodeParams,
    execute: async (_id, params: Static<typeof updateNodeParams>) => {
      const store = opts.getStore();
      const id = findNodeByName(store.nodes, params.name)?.id;
      if (!id) throw new Error(`unknown node: ${params.name}`);
      const p = params.patch;
      const changed: string[] = [];
      const netopsPatch: Record<string, unknown> = {};
      if (p.vendor !== undefined) netopsPatch.vendor = p.vendor;
      if (p.simulated !== undefined) {
        const node = store.nodes.find((n) => n.id === id)!;
        const why = p.simulated ? simulationRefusal(p.vendor ?? node.netops?.vendor, !!node.gns3) : null;
        if (why) throw new Error(`${params.name}: ${why}`);
        netopsPatch.simulated = p.simulated || undefined;
      }
      if (p.mgmt_ip !== undefined) netopsPatch.mgmt_ip = p.mgmt_ip;
      if (p.tags !== undefined) netopsPatch.tags = p.tags;
      // Rename first: a refused name must leave the node untouched. The whole
      // call is one undo step, so netops records only when the rename didn't.
      const rename = p.new_name === undefined ? null : store.renameNode(id, p.new_name);
      if (rename && !rename.ok) throw new Error(renameRefusalText(params.name, rename));
      const renamed = !!rename?.changed;
      if (renamed) changed.push(`name → ${rename.name}`);
      if (Object.keys(netopsPatch).length > 0) {
        store.updateNetops(id, netopsPatch, { recordHistory: !renamed });
        changed.push(...Object.keys(netopsPatch));
      }
      if (changed.length === 0) return textResult("No changes.");
      const outcome = renamed ? await gns3Outcome(opts.getStore()) : "";
      const finalName = opts.getStore().nodes.find((n) => n.id === id)?.name;
      const renamedNote = renamed && finalName && finalName !== rename.name ? ` (GNS3 named it ${finalName})` : "";
      return textResult(`Updated ${params.name}: ${changed.join(", ")}${renamedNote}${outcome}`);
    },
  };

  const relayout: AgentTool<typeof relayoutParams> = {
    name: "relayout",
    // Gated on a user decision: only one approval can be on screen at a time.
    executionMode: "sequential",
    label: "Re-run automatic layout",
    description: "Re-run automatic layout on the current topology. Use when nodes overlap or the diagram looks cluttered.",
    parameters: relayoutParams,
    execute: async (_id, params: Static<typeof relayoutParams>, signal) => {
      const store = opts.getStore();
      const direction: LayoutDirection = (params.direction as LayoutDirection) ?? "LR";
      const approved =
        store.nodes.length === 0 ||
        (await approve(
          "relayout",
          {
            title: "Re-run automatic layout",
            note: `Positions of all ${store.nodes.length} node(s) will be recalculated (${direction}). Nothing is added or removed.`,
          },
          signal,
        ));
      if (!approved) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      // The user may have edited the canvas while the approval bubble was
      // open: lay out what is there now, and only move nodes (x, y), so
      // nothing added, removed or renamed meanwhile is undone.
      const cur = opts.getStore();
      const laidOut = layoutNodes(cur.nodes, cur.links, { direction });
      cur.replaceTopology(mergePositions(cur.nodes, laidOut), cur.links);
      const outcome = await gns3Outcome(opts.getStore());
      return textResult(`Relayout complete (${direction}).${outcome}`);
    },
  };

  const arrangeNodes: AgentTool<typeof arrangeNodesParams> = {
    name: "arrange_nodes",
    // Gated on a user decision: only one approval can be on screen at a time.
    executionMode: "sequential",
    label: "Arrange nodes into a shape",
    description:
      "Move existing nodes into a specific arrangement, e.g. 'make the three routers a triangle' or " +
      "'put the firewall above the core'. Give a position for each node to move, relative to the " +
      "others in the list; the group stays where it is on the canvas and is scaled and de-overlapped " +
      "automatically. Nodes not listed don't move. For a generic tidy-up, use relayout instead.",
    parameters: arrangeNodesParams,
    execute: async (_id, params: Static<typeof arrangeNodesParams>, signal) => {
      const store = opts.getStore();
      const { moving, missing } = arrangeNodePositions(store.nodes, params.positions);
      if (moving.length === 0) throw new Error(`unknown node(s): ${missing.join(", ")}`);

      const approved = await approve(
        "arrange_nodes",
        {
          title: "Arrange nodes",
          note: `${moving.length} node(s) will move: ${moving.map((n) => n.name).join(", ")}. Nothing is added or removed.`,
        },
        signal,
      );
      if (!approved) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      // Recompute against the canvas as it is now (the user may have moved,
      // added or deleted nodes while the approval bubble was open), and only
      // move nodes: everything else stays as the user left it.
      const cur = opts.getStore();
      const now = arrangeNodePositions(cur.nodes, params.positions);
      if (now.moving.length === 0) {
        return textResult(`Nothing arranged: ${now.missing.join(", ")} no longer on the canvas.`);
      }
      cur.replaceTopology(mergePositions(cur.nodes, now.arranged), cur.links);
      const outcome = await gns3Outcome(opts.getStore());
      const unknown = now.missing.length ? `\nUnknown node(s): ${now.missing.join(", ")}` : "";
      return textResult(`Arranged ${now.moving.length} node(s).${outcome}${unknown}`);
    },
  };

  const checkState: AgentTool<typeof checkStateParams> = {
    name: "check_state",
    executionMode: "sequential",
    label: "Check network state",
    description:
      "Collect the live state of every device (interfaces, addressing, MTU, OSPF process, areas and " +
      "neighbors) and run checks across the topology's links: link down or disabled, subnet or MTU " +
      "mismatch, OSPF area mismatch, OSPF on one end only, missing or stuck adjacencies (with the " +
      "likely cause), duplicate router IDs, areas cut off from area 0. Read-only; the results also " +
      "appear on the user's canvas. Returns per-device facts and the findings. Prefer this over " +
      "run_commands for 'what's the state of the network' or 'why doesn't X work' questions. " +
      "VyOS and Cisco IOS devices only for now.",
    parameters: checkStateParams,
    execute: async (_toolCallId, params: Static<typeof checkStateParams>) => {
      const latest = useStateCheck.getState().snapshot;
      const reuse = !!latest && !params.refresh && Date.now() - latest.at < STATE_CHECK_REUSE_MS;
      const snap = reuse
        ? latest
        : await runStateCheck({
            sidecar: opts.sidecar,
            runner: opts.runner,
            summarize: false,
          });
      if (!snap) {
        return textResult(`The state check couldn't run: ${useStateCheck.getState().error ?? "unknown error"}`);
      }
      const { nodes, links } = opts.getStore();
      const details: StateCheckDetails = {
        stateCheck: true,
        at: snap.at,
        devices: Object.keys(snap.devices).length,
        reused: reuse,
        findings: snap.findings.map((f) => ({ id: f.id, severity: f.severity, title: f.title, nodeIds: f.nodeIds })),
      };
      const when = new Date(snap.at).toLocaleTimeString();
      const head = reuse ? `Latest check, taken at ${when} (pass refresh=true to re-run)` : `Checked at ${when}`;
      return textResult(`${head}.\n\n${snapshotDigest(snap, nodes, links)}`, details);
    },
  };

  return [
    runCommands,
    checkState,
    listDevices,
    generateTopology,
    addNodes,
    addLinks,
    removeItems,
    updateNode,
    relayout,
    arrangeNodes,
  ] as AgentTool<TSchema>[];
}

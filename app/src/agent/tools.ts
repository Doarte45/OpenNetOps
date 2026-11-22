import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Static, TSchema } from "typebox";
import { Type } from "typebox";
import type { Batch, BatchResult, SidecarClient } from "../lib/sidecar";
import {
  genId,
  type OnopsLink,
  type OnopsNode,
  type TopologyState,
} from "../editor/topologyStore";
import { DEVICE_BOX, SYMBOLS, symbolByKind } from "../editor/symbols";
import {
  centroidOf,
  layoutNodes,
  layoutWithHints,
  scaleHints,
  separate,
  type LayoutDirection,
  type PositionHint,
} from "../editor/autoLayout";
import { nextInterfaceName } from "../editor/interfaces";
import { useRuntimeStatus } from "./runtimeStatusStore";
import { recordOperation } from "./operationHistoryStore";
import { useGns3 } from "../gns3/gns3Store";
import { flushGns3, getGns3Templates, isGns3Managed, nodeFromTemplate } from "../gns3/gns3Sync";
import { templateFitsKind, templatesForKind } from "../gns3/Gns3TemplatePicker";
import type { Gns3Template } from "../lib/sidecar";
import { runStateCheck, useStateCheck } from "../stateCheck/stateCheckStore";
import { snapshotDigest } from "../stateCheck/digest";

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

export interface DeviceSummary {
  name: string;
  vendor: string;
  mgmt_ip: string;
  tags: string[];
  /** "console" when reached through a (GNS3) console rather than SSH. */
  transport?: "ssh" | "console";
  /** Live GNS3 run state ("started", "stopped", …) when known. */
  gns3_status?: string | null;
}

export interface LinkSummary {
  source: string; // device name
  source_interface?: string;
  target: string;
  target_interface?: string;
}

export interface TopologyView {
  devices: DeviceSummary[];
  links: LinkSummary[];
  /** Device names the user currently has selected on the canvas. The agent
   *  should treat this as a default scope for ambiguous requests. */
  selected_devices: string[];
}

interface BuildToolsOptions {
  sidecar: SidecarClient;
  getTopology: () => TopologyView;
  /** Access the editor's Zustand store. Each call reads fresh state. */
  getStore: () => TopologyState;
  requestApproval: ApprovalHandler;
  /** Whether the credential store is currently unlocked. */
  isVaultUnlocked: () => boolean;
  /** Prompt the user to unlock the credential store on demand. Resolves true
   *  once unlocked, false if the user cancels. */
  requestUnlock: (context?: string) => Promise<boolean>;
  /** Latest natural-language user request, used to label operation-history
   *  records. Optional — falls back to a generic label when unavailable. */
  getRequestContext?: () => string;
}

/** Names of batch targets that are real (non-fake) devices and therefore need
 *  credentials. Matching is case-insensitive like findNodeIdByName; unknown
 *  device names count as real (conservative — the backend rejects them anyway). */
export function realDeviceTargets(
  batches: Pick<Batch, "device">[],
  devices: Pick<DeviceSummary, "name" | "vendor">[],
): string[] {
  const vendorByName = new Map(devices.map((d) => [d.name.toLowerCase(), d.vendor]));
  const targets: string[] = [];
  for (const b of batches) {
    if (vendorByName.get(b.device.toLowerCase()) === "fake") continue;
    if (!targets.includes(b.device)) targets.push(b.device);
  }
  return targets;
}

function formatBatchResults(results: BatchResult[]): string {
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

const kindSchema = Type.Union(
  [
    Type.Literal("router"),
    Type.Literal("switch"),
    Type.Literal("multilayer_switch"),
    Type.Literal("firewall"),
    Type.Literal("asa"),
    Type.Literal("cloud"),
    Type.Literal("nat"),
    Type.Literal("computer"),
    Type.Literal("vpcs"),
    Type.Literal("hub"),
  ],
  { description: "Device kind. One of: " + SYMBOLS.map((s) => s.kind).join(", ") },
);

const nodeSpecSchema = Type.Object({
  name: Type.String({ description: "Unique node name (e.g. 'spine-1', 'core-r1')" }),
  kind: kindSchema,
  vendor: Type.Optional(Type.String({ description: "Vendor id (e.g. 'cisco_ios', 'arista_eos', 'fake'). Defaults from kind." })),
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

const positionSchema = Type.Object(
  {
    x: Type.Number(),
    y: Type.Number(),
  },
  {
    description:
      "Approximate centre of the node in a reference picture, x to the right and y downward. " +
      "Use one unit for both axes (e.g. estimated image pixels) so the aspect ratio holds; " +
      "only relative placement matters — the canvas is scaled and de-overlapped automatically.",
  },
);

const generateNodeSpecSchema = Type.Object({
  ...nodeSpecSchema.properties,
  position: Type.Optional(positionSchema),
});

const linkSpecSchema = Type.Object({
  source: Type.String({ description: "Source node name" }),
  target: Type.String({ description: "Target node name" }),
  source_interface: Type.Optional(Type.String()),
  target_interface: Type.Optional(Type.String()),
});

const layoutDirSchema = Type.Optional(
  Type.Union([Type.Literal("LR"), Type.Literal("TB")], {
    description: "Layout direction: LR (left-to-right) or TB (top-to-bottom). Default LR.",
  }),
);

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

const addLinksParams = Type.Object({
  links: Type.Array(linkSpecSchema, { minItems: 1 }),
});

const removeItemsParams = Type.Object({
  nodes: Type.Optional(Type.Array(Type.String(), { description: "Node names to remove. Incident links are removed too." })),
  links: Type.Optional(
    Type.Array(
      Type.Object({ source: Type.String(), target: Type.String() }),
      { description: "Links to remove, identified by endpoint names (order-insensitive)." },
    ),
  ),
});

const updateNodeParams = Type.Object({
  name: Type.String({ description: "Current node name" }),
  patch: Type.Object({
    new_name: Type.Optional(Type.String()),
    vendor: Type.Optional(Type.String()),
    mgmt_ip: Type.Optional(Type.String()),
    tags: Type.Optional(Type.Array(Type.String())),
  }),
});

const relayoutParams = Type.Object({ direction: layoutDirSchema });

const arrangeNodesParams = Type.Object({
  positions: Type.Array(
    Type.Object({
      name: Type.String({ description: "Node name" }),
      x: Type.Number(),
      y: Type.Number(),
    }),
    {
      minItems: 2,
      description:
        "Where each node should sit relative to the others, x to the right and y downward, " +
        "in any one unit (e.g. a 0-100 grid). Only relative placement matters. Nodes not listed stay put.",
    },
  ),
});

type NodeSpec = Static<typeof nodeSpecSchema>;
type LinkSpec = Static<typeof linkSpecSchema>;

function buildNode(spec: NodeSpec): OnopsNode {
  const sym = symbolByKind(spec.kind);
  const nodeType = sym?.nodeType ?? "router";
  const vendor = spec.vendor ?? sym?.defaultVendor ?? "fake";
  return {
    id: genId(),
    name: spec.name,
    kind: spec.kind,
    node_type: nodeType,
    x: 0,
    y: 0,
    netops: {
      vendor,
      mgmt_ip: spec.mgmt_ip ?? "",
      ...(spec.tags ? { tags: spec.tags } : {}),
    },
  };
}

function findNodeIdByName(nodes: OnopsNode[], name: string): string | null {
  // Case-insensitive fallback so the LLM's casing doesn't matter.
  const exact = nodes.find((n) => n.name === name);
  if (exact) return exact.id;
  const ci = nodes.find((n) => n.name.toLowerCase() === name.toLowerCase());
  return ci?.id ?? null;
}

/** Build OnopsLink for a spec against a known set of nodes. Auto-assigns
 *  interface names per vendor convention when the caller didn't supply them. */
function buildLink(
  spec: LinkSpec,
  nodes: OnopsNode[],
  takenIfacesByNode: Map<string, string[]>,
): { link: OnopsLink | null; error: string | null } {
  const sId = findNodeIdByName(nodes, spec.source);
  const tId = findNodeIdByName(nodes, spec.target);
  if (!sId) return { link: null, error: `unknown source node: ${spec.source}` };
  if (!tId) return { link: null, error: `unknown target node: ${spec.target}` };
  if (sId === tId) return { link: null, error: `self-loop not allowed on ${spec.source}` };

  const sNode = nodes.find((n) => n.id === sId)!;
  const tNode = nodes.find((n) => n.id === tId)!;
  const sVendor = sNode.netops?.vendor ?? "fake";
  const tVendor = tNode.netops?.vendor ?? "fake";

  const sTaken = takenIfacesByNode.get(sId) ?? [];
  const tTaken = takenIfacesByNode.get(tId) ?? [];
  const sPick = gns3Port(sNode, spec.source_interface, sTaken);
  const tPick = gns3Port(tNode, spec.target_interface, tTaken);
  if (sPick?.error || tPick?.error) {
    return { link: null, error: `${spec.source}<->${spec.target}: ${sPick?.error ?? tPick?.error}` };
  }
  const sIface = sPick ? sPick.name : spec.source_interface ?? nextInterfaceName(sVendor, sTaken);
  const tIface = tPick ? tPick.name : spec.target_interface ?? nextInterfaceName(tVendor, tTaken);
  if (sIface) takenIfacesByNode.set(sId, [...sTaken, sIface]);
  if (tIface) takenIfacesByNode.set(tId, [...tTaken, tIface]);

  return {
    link: {
      id: genId(),
      source: sId,
      target: tId,
      source_interface: sIface,
      target_interface: tIface,
    },
    error: null,
  };
}

/** Port choice for a link end on a GNS3 node: a real, free port. Null when
 *  the node isn't a GNS3 node (use the vendor naming). A node still being
 *  created has no known ports yet: name stays undefined and the GNS3 sync
 *  picks a free port. */
function gns3Port(
  node: OnopsNode,
  requested: string | undefined,
  taken: string[],
): { name?: string; error?: string } | null {
  if (!isGns3Managed(node)) return null;
  const ports = node.gns3?.ports ?? [];
  if (ports.length === 0) return node.gns3?.node_id ? null : { name: requested };
  if (requested) {
    if (!ports.some((p) => p.name === requested)) {
      return { error: `${node.name} has no port ${requested} (it has ${ports.map((p) => p.name).join(", ")})` };
    }
    if (taken.includes(requested)) return { error: `${node.name} ${requested} is already in use` };
    return { name: requested };
  }
  const free = ports.find((p) => !taken.includes(p.name));
  if (!free) return { error: `${node.name} has no free ports (all ${ports.length} in use)` };
  return { name: free.name };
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

function takenIfacesFor(nodes: OnopsNode[], links: OnopsLink[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const l of links) {
    if (l.source_interface) {
      const arr = m.get(l.source) ?? [];
      arr.push(l.source_interface);
      m.set(l.source, arr);
    }
    if (l.target_interface) {
      const arr = m.get(l.target) ?? [];
      arr.push(l.target_interface);
      m.set(l.target, arr);
    }
  }
  // Make sure every node has an entry (even empty) so callers can read freely.
  for (const n of nodes) if (!m.has(n.id)) m.set(n.id, []);
  return m;
}

/** "r1 ↔ r2" label for approval summaries; falls back to raw ids. */
function linkLabel(l: OnopsLink, nodes: OnopsNode[]): string {
  const name = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  return `${name(l.source)} ↔ ${name(l.target)}`;
}

const REJECTED_TOPOLOGY_CHANGE =
  "User rejected the topology change. The diagram was not modified.";
const REJECTED_COMMANDS = "User rejected the config batch. No commands were executed.";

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
 *  when every call in the batch was rejected; shouldStopAfterTurn in agent.ts
 *  covers batches where another tool ran alongside. Either way the model gets
 *  no further turn to retry or argue. */
export function rejectedResult(text: string): AgentToolResult<RejectedDetails> {
  return { content: [{ type: "text", text }], details: { rejected: true }, terminate: true };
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
    const id = findNodeIdByName(nodes, p.name);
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

export function buildTools(opts: BuildToolsOptions): AgentTool<TSchema>[] {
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
      const batches = params.batches as Batch[];
      const needsApproval = batches.some((b) => b.mode === "config");
      const startedAt = Date.now();
      const topologyPath = opts.getStore().filePath;
      const request = opts.getRequestContext?.() || "Agent run_commands";
      const devices = [...new Set(batches.map((b) => b.device))];
      const approval = needsApproval ? "approved" : "not_required";
      const realTargets = realDeviceTargets(batches, opts.getTopology().devices);
      if (realTargets.length > 0 && !opts.isVaultUnlocked()) {
        const ok = await opts.requestUnlock(
          `The agent wants to run commands on real device(s): ${realTargets.join(", ")}.`,
        );
        if (!ok || signal?.aborted) {
          return {
            content: [
              {
                type: "text",
                text: "User declined to unlock the credential store; commands targeting real devices were not run.",
              },
            ],
            details: null,
          };
        }
      }
      if (needsApproval) {
        const decision = await opts.requestApproval({ kind: "commands", batches });
        // A run stopped while the bubble was up must never execute, whatever
        // the bubble later resolved to.
        if (decision === "reject" || signal?.aborted) {
          recordOperation({
            source: "agent",
            request,
            topologyPath,
            startedAt,
            durationMs: Date.now() - startedAt,
            approval: "rejected",
            devices,
            batches: null,
          });
          return rejectedResult(REJECTED_COMMANDS);
        }
      }
      const status = useRuntimeStatus.getState();
      for (const b of batches) status.setStatus(b.device, "running");
      try {
        const response = await opts.sidecar.execute(batches);
        for (const r of response.batches) {
          status.setStatus(r.device, r.ok ? "success" : "failed");
        }
        recordOperation({
          source: "agent",
          request,
          topologyPath,
          startedAt,
          durationMs: Date.now() - startedAt,
          approval,
          devices,
          batches: response.batches,
        });
        return {
          content: [{ type: "text", text: formatBatchResults(response.batches) }],
          details: response.batches,
        };
      } catch (e) {
        for (const b of batches) status.setStatus(b.device, "failed");
        recordOperation({
          source: "agent",
          request,
          topologyPath,
          startedAt,
          durationMs: Date.now() - startedAt,
          approval,
          devices,
          batches: null,
          error: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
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
      const lines: string[] = [];
      if (topo.devices.length === 0) {
        lines.push("(no topology loaded)");
      } else {
        lines.push("Devices:");
        for (const d of topo.devices) {
          const tag = d.tags.length ? ` [${d.tags.join(", ")}]` : "";
          const via =
            d.transport === "console" ? ", via console" : d.mgmt_ip ? `, ${d.mgmt_ip}` : "";
          const run = d.gns3_status ? `, GNS3 node ${d.gns3_status}` : "";
          lines.push(`- ${d.name} (${d.vendor}${via}${run})${tag}`);
        }
      }
      if (topo.links.length > 0) {
        lines.push("");
        lines.push("Links:");
        for (const l of topo.links) {
          const a = l.source_interface ? `${l.source}:${l.source_interface}` : l.source;
          const b = l.target_interface ? `${l.target}:${l.target_interface}` : l.target;
          lines.push(`- ${a} ↔ ${b}`);
        }
      }
      const store = opts.getStore();
      if (store.gns3Link) {
        const { live } = gns3Target(store);
        lines.push("");
        lines.push(
          `This topology is the GNS3 project "${store.gns3Link.project_name ?? store.gns3Link.project_id}"` +
            (live ? "; edits are made there too." : " (GNS3 server not connected right now)."),
        );
        const portLines = store.nodes
          .filter((n) => isGns3Managed(n) && n.gns3?.ports?.length)
          .map((n) => {
            const used = store.links.filter((l) => l.source === n.id || l.target === n.id).length;
            return `${n.name} ${used}/${n.gns3!.ports!.length}`;
          });
        if (portLines.length) lines.push(`Ports in use: ${portLines.join(", ")}`);
        if (live) {
          try {
            const templates = await getGns3Templates();
            lines.push(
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
      if (topo.selected_devices.length > 0) {
        lines.push("");
        lines.push(`Selected on canvas: ${topo.selected_devices.join(", ")}`);
        const status = useRuntimeStatus.getState();
        for (const name of topo.selected_devices) {
          status.setStatus(name, "referenced");
        }
      }
      return { content: [{ type: "text", text: lines.join("\n") }], details: topo };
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
      const names = new Set<string>();
      for (const ns of params.nodes) {
        if (names.has(ns.name)) {
          throw new Error(`duplicate node name in request: ${ns.name}`);
        }
        names.add(ns.name);
      }
      const newNodes = params.nodes.map(buildNode);
      const taken = takenIfacesFor(newNodes, []);
      const newLinks: OnopsLink[] = [];
      const errors: string[] = [];
      for (const ls of params.links) {
        const { link, error } = buildLink(ls, newNodes, taken);
        if (link) newLinks.push(link);
        else if (error) errors.push(error);
      }
      const hints = new Map<string, PositionHint>();
      params.nodes.forEach((ns, i) => {
        if (ns.position) hints.set(newNodes[i].id, ns.position);
      });
      const laidOut = layoutWithHints(newNodes, newLinks, hints, { direction: params.layout ?? "LR" });
      const canvasEmpty = store.nodes.length === 0 && store.links.length === 0;
      if (!canvasEmpty) {
        const decision = await opts.requestApproval({
          kind: "topology",
          tool: "generate_topology",
          summary: {
            title: "Replace entire topology",
            before: { nodes: store.nodes.length, links: store.links.length },
            after: { nodes: laidOut.length, links: newLinks.length },
            removedNodes: store.nodes.map((n) => n.name),
            removedLinks: store.links.map((l) => linkLabel(l, store.nodes)),
            addedNodes: laidOut.map((n) => n.name),
            addedLinks: newLinks.map((l) => linkLabel(l, laidOut)),
          },
        });
        if (decision === "reject" || signal?.aborted) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      }
      store.replaceTopology(laidOut, newLinks, params.name);
      const summary =
        `Generated ${laidOut.length} node(s) and ${newLinks.length} link(s).` +
        (errors.length ? `\nSkipped links:\n- ${errors.join("\n- ")}` : "");
      return { content: [{ type: "text", text: summary }], details: null };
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
        if (findNodeIdByName(existing, ns.name)) {
          throw new Error(`node name already exists: ${ns.name}`);
        }
      }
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

      const linksIn = params.links ?? [];
      const taken = takenIfacesFor(allNodes, store.links);
      const newLinks: OnopsLink[] = [];
      const errors: string[] = [];
      for (const ls of linksIn) {
        const { link, error } = buildLink(ls, allNodes, taken);
        if (link) newLinks.push(link);
        else if (error) errors.push(error);
      }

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

      if (gns3.linked) {
        // These become real VMs/containers on the GNS3 server.
        const decision = await opts.requestApproval({
          kind: "topology",
          tool: "add_nodes",
          summary: {
            title: "Add nodes to the GNS3 project",
            before: { nodes: store.nodes.length, links: store.links.length },
            after: {
              nodes: store.nodes.length + laidOutNew.length,
              links: store.links.length + newLinks.length,
            },
            removedNodes: [],
            removedLinks: [],
            addedNodes: laidOutNew.map((n) => `${n.name} (${n.gns3?.template_name ?? "?"})`),
            addedLinks: newLinks.map((l) => linkLabel(l, allNodes)),
            note: "They're created in GNS3, stopped and unconfigured.",
          },
        });
        if (decision === "reject" || signal?.aborted) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      }
      store.addNodesAndLinks(laidOutNew, newLinks);
      const outcome = await gns3Outcome(opts.getStore());
      const summary =
        `Added ${laidOutNew.length} node(s) and ${newLinks.length} link(s).` +
        (skipped.length ? `\nSkipped nodes:\n- ${skipped.join("\n- ")}` : "") +
        (errors.length ? `\nSkipped links:\n- ${errors.join("\n- ")}` : "") +
        outcome;
      return { content: [{ type: "text", text: summary }], details: null };
    },
  };

  const addLinks: AgentTool<typeof addLinksParams> = {
    name: "add_links",
    label: "Add links between existing nodes",
    description: "Add links between nodes that already exist in the topology. Reference endpoints by name.",
    parameters: addLinksParams,
    execute: async (_id, params: Static<typeof addLinksParams>) => {
      const store = opts.getStore();
      const taken = takenIfacesFor(store.nodes, store.links);
      const newLinks: OnopsLink[] = [];
      const errors: string[] = [];
      for (const ls of params.links) {
        const { link, error } = buildLink(ls, store.nodes, taken);
        if (link) newLinks.push(link);
        else if (error) errors.push(error);
      }
      store.addNodesAndLinks([], newLinks);
      const outcome = newLinks.length ? await gns3Outcome(opts.getStore()) : "";
      const summary =
        `Added ${newLinks.length} link(s).` +
        (errors.length ? `\nSkipped:\n- ${errors.join("\n- ")}` : "") +
        outcome;
      return { content: [{ type: "text", text: summary }], details: null };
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
        const id = findNodeIdByName(store.nodes, name);
        if (id) nodeIdsToRemove.add(id);
        else missing.push(name);
      }

      const linkIdsToRemove = new Set<string>();
      const unmatchedLinks: string[] = [];
      for (const lp of linkPairs) {
        const a = findNodeIdByName(store.nodes, lp.source);
        const b = findNodeIdByName(store.nodes, lp.target);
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
        const decision = await opts.requestApproval({
          kind: "topology",
          tool: "remove_items",
          summary: {
            title: "Remove items",
            before: { nodes: store.nodes.length, links: store.links.length },
            after: {
              nodes: store.nodes.length - nodeIdsToRemove.size,
              links: store.links.length - goneLinks.length,
            },
            removedNodes: store.nodes
              .filter((n) => nodeIdsToRemove.has(n.id))
              .map((n) => n.name),
            removedLinks: goneLinks.map((l) => linkLabel(l, store.nodes)),
            addedNodes: [],
            addedLinks: [],
            ...(store.gns3Link && nodeIdsToRemove.size > 0
              ? { note: "Removed nodes are deleted from the GNS3 project, disks included." }
              : {}),
          },
        });
        if (decision === "reject" || signal?.aborted) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
        store.removeNodesAndLinks([...nodeIdsToRemove], [...linkIdsToRemove]);
      }

      const parts: string[] = [
        `Removed ${nodeIdsToRemove.size} node(s) and ${linkIdsToRemove.size} link(s).` +
          (nodeIdsToRemove.size || linkIdsToRemove.size ? await gns3Outcome(opts.getStore()) : ""),
      ];
      if (missing.length) parts.push(`Unknown node(s): ${missing.join(", ")}`);
      if (unmatchedLinks.length) parts.push(`No matching link(s): ${unmatchedLinks.join(", ")}`);
      return { content: [{ type: "text", text: parts.join("\n") }], details: null };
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
      const id = findNodeIdByName(store.nodes, params.name);
      if (!id) throw new Error(`unknown node: ${params.name}`);
      const p = params.patch;
      const changed: string[] = [];
      const netopsPatch: Record<string, unknown> = {};
      if (p.vendor !== undefined) netopsPatch.vendor = p.vendor;
      if (p.mgmt_ip !== undefined) netopsPatch.mgmt_ip = p.mgmt_ip;
      if (p.tags !== undefined) netopsPatch.tags = p.tags;
      const willRename = p.new_name !== undefined;
      const willPatchNetops = Object.keys(netopsPatch).length > 0;
      if (!willRename && !willPatchNetops) {
        return { content: [{ type: "text", text: "No changes." }], details: null };
      }

      // One history entry for the whole tool call: rename via the
      // history-free updateNode, netops with recording suppressed.
      if (willRename) {
        const clash = findNodeIdByName(store.nodes, p.new_name!);
        if (clash && clash !== id) {
          throw new Error(`a node named ${p.new_name} already exists`);
        }
      }
      store.beginHistoryEntry();
      if (willRename) {
        store.updateNode(id, { name: p.new_name });
        changed.push(`name → ${p.new_name}`);
      }
      if (willPatchNetops) {
        store.updateNetops(id, netopsPatch, { recordHistory: false });
        for (const k of Object.keys(netopsPatch)) changed.push(k);
      }
      const outcome = willRename ? await gns3Outcome(opts.getStore()) : "";
      const finalName = opts.getStore().nodes.find((n) => n.id === id)?.name;
      const renamedNote =
        willRename && finalName && finalName !== p.new_name ? ` (GNS3 named it ${finalName})` : "";
      return {
        content: [{ type: "text", text: `Updated ${params.name}: ${changed.join(", ")}${renamedNote}${outcome}` }],
        details: null,
      };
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
      if (store.nodes.length > 0) {
        const counts = { nodes: store.nodes.length, links: store.links.length };
        const decision = await opts.requestApproval({
          kind: "topology",
          tool: "relayout",
          summary: {
            title: "Re-run automatic layout",
            before: counts,
            after: counts,
            removedNodes: [],
            removedLinks: [],
            addedNodes: [],
            addedLinks: [],
            note:
              `Positions of all ${store.nodes.length} node(s) will be ` +
              `recalculated (${direction}). Nothing is added or removed.`,
          },
        });
        if (decision === "reject" || signal?.aborted) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      }
      // The user may have edited the canvas while the approval bubble was
      // open: lay out what is there now, and only move nodes (x, y), so
      // nothing added, removed or renamed meanwhile is undone.
      const cur = opts.getStore();
      const laidOut = layoutNodes(cur.nodes, cur.links, { direction });
      cur.replaceTopology(mergePositions(cur.nodes, laidOut), cur.links);
      const outcome = await gns3Outcome(opts.getStore());
      return { content: [{ type: "text", text: `Relayout complete (${direction}).${outcome}` }], details: null };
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

      const counts = { nodes: store.nodes.length, links: store.links.length };
      const decision = await opts.requestApproval({
        kind: "topology",
        tool: "arrange_nodes",
        summary: {
          title: "Arrange nodes",
          before: counts,
          after: counts,
          removedNodes: [],
          removedLinks: [],
          addedNodes: [],
          addedLinks: [],
          note:
            `${moving.length} node(s) will move: ${moving.map((n) => n.name).join(", ")}. ` +
            "Nothing is added or removed.",
        },
      });
      if (decision === "reject" || signal?.aborted) return rejectedResult(REJECTED_TOPOLOGY_CHANGE);
      // Recompute against the canvas as it is now (the user may have moved,
      // added or deleted nodes while the approval bubble was open), and only
      // move nodes: everything else stays as the user left it.
      const cur = opts.getStore();
      const now = arrangeNodePositions(cur.nodes, params.positions);
      if (now.moving.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `Nothing arranged: ${now.missing.join(", ")} no longer on the canvas.`,
            },
          ],
          details: null,
        };
      }
      cur.replaceTopology(mergePositions(cur.nodes, now.arranged), cur.links);
      const outcome = await gns3Outcome(opts.getStore());
      const text =
        `Arranged ${now.moving.length} node(s).${outcome}` +
        (now.missing.length ? `
Unknown node(s): ${now.missing.join(", ")}` : "");
      return { content: [{ type: "text", text }], details: null };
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
      "VyOS devices only for now.",
    parameters: checkStateParams,
    execute: async (_toolCallId, params: Static<typeof checkStateParams>) => {
      const latest = useStateCheck.getState().snapshot;
      const reuse = !!latest && !params.refresh && Date.now() - latest.at < STATE_CHECK_REUSE_MS;
      const snap = reuse
        ? latest
        : await runStateCheck({
            sidecar: opts.sidecar,
            ensureUnlocked: (ctx) => (opts.isVaultUnlocked() ? Promise.resolve(true) : opts.requestUnlock(ctx)),
            summarize: false,
          });
      if (!snap) {
        return {
          content: [
            { type: "text", text: `The state check couldn't run: ${useStateCheck.getState().error ?? "unknown error"}` },
          ],
          details: null,
        };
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
      return {
        content: [
          {
            type: "text",
            text: `${reuse ? `Latest check, taken at ${when} (pass refresh=true to re-run)` : `Checked at ${when}`}.

${snapshotDigest(snap, nodes, links)}`,
          },
        ],
        details,
      };
    },
  };

  return [
    runCommands as AgentTool<TSchema>,
    checkState as AgentTool<TSchema>,
    listDevices as AgentTool<TSchema>,
    generateTopology as AgentTool<TSchema>,
    addNodes as AgentTool<TSchema>,
    addLinks as AgentTool<TSchema>,
    removeItems as AgentTool<TSchema>,
    updateNode as AgentTool<TSchema>,
    relayout as AgentTool<TSchema>,
    arrangeNodes as AgentTool<TSchema>,
  ];
}

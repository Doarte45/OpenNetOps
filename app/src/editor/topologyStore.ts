import { create } from "zustand";
import { nextInterfaceName, rederiveInterfaceName } from "./interfaces";
import { layoutNodes, type LayoutDirection } from "./autoLayout";
import type { TopologyWarning } from "../lib/sidecar";

/** How the executor reaches a device: SSH to mgmt_ip, or telnet to a
 *  console (a GNS3 node's console, or a terminal server). */
export type Transport = "ssh" | "console";

export interface NetopsConfig {
  vendor: string;
  mgmt_ip: string;
  mgmt_port?: number;
  credential_ref?: string;
  tags?: string[];
  /** Defaults to "ssh" when absent (files from before consoles existed). */
  transport?: Transport;
  console_host?: string;
  console_port?: number;
}

/** One of a GNS3 node's ports: its name and where GNS3 addresses it. */
export interface Gns3Port {
  name: string;
  adapter_number: number;
  port_number: number;
}

/** Where a node lives on a GNS3 server. Set by the import, or by the GNS3
 *  sync once a node added on the canvas has been created there. */
export interface Gns3NodeMeta {
  project_id: string;
  /** Empty until the node exists in GNS3 (added on the canvas, not yet
   *  created). */
  node_id: string;
  template_id?: string | null;
  template_name?: string | null;
  /** Run state at import time; live state comes from polling. */
  status?: string | null;
  /** Why the importer picked this node's vendor (shown in the inspector). */
  vendor_reason?: string;
  /** Size of the node's GNS3 symbol, to convert positions. */
  width?: number;
  height?: number;
  /** Every port the node has. Its length is the most links it can take. */
  ports?: Gns3Port[];
}

/** The GNS3 project an imported document is linked to. */
export interface Gns3Link {
  server_url: string;
  project_id: string;
  project_name?: string;
}

export type ShapeKind = "rect" | "circle" | "text";

export interface OnopsShape {
  kind: ShapeKind;
  width: number;
  height: number;
  fill?: string;
  /** 0..1 alpha for the fill. Defaults to 0.12 when unset. */
  fillOpacity?: number;
  stroke?: string;
  /** 0..1 alpha for the stroke. Defaults to 1 when unset. */
  strokeOpacity?: number;
  strokeWidth?: number;
  /** Text content for text nodes; optional label for rect/circle. */
  text?: string;
  fontSize?: number;
  /** Text color. */
  color?: string;
}

export interface OnopsNode {
  id: string;
  name: string;
  kind: string; // SymbolKind.kind, or "shape-rect" | "shape-circle" | "text" for annotations
  node_type: string;
  x: number;
  y: number;
  netops?: NetopsConfig;
  /** Present only for annotation nodes (rect, circle, text). */
  shape?: OnopsShape;
  /** Present on nodes imported from a GNS3 project. */
  gns3?: Gns3NodeMeta;
}

export interface OnopsLink {
  id: string;
  source: string; // node id
  target: string; // node id
  /** React Flow handle id on the source node ("t"/"b"/"l"/"r"). */
  source_handle?: string;
  /** React Flow handle id on the target node. */
  target_handle?: string;
  /** Interface name on the source device (e.g. "GigabitEthernet0/0", "eth0"). */
  source_interface?: string;
  /** Interface name on the target device. */
  target_interface?: string;
  source_port?: number;
  target_port?: number;
  /** The GNS3 link this is, on a GNS3-linked topology. */
  gns3_link_id?: string;
}

export type SelectionItem =
  | { kind: "node"; id: string }
  | { kind: "edge"; id: string };

export type ToolMode =
  | "select"
  | "pan"
  | "rect"
  | "circle"
  | "text"
  | "link"
  | "eraser";

const SHAPE_DEFAULTS: Record<ShapeKind, OnopsShape> = {
  rect: { kind: "rect", width: 220, height: 140, fill: "#1f6feb", fillOpacity: 0.12, stroke: "#1f6feb", strokeOpacity: 1, strokeWidth: 1.5 },
  circle: { kind: "circle", width: 180, height: 180, fill: "#d29922", fillOpacity: 0.10, stroke: "#d29922", strokeOpacity: 1, strokeWidth: 1.5 },
  text: { kind: "text", width: 160, height: 32, text: "Text", fontSize: 16 }, // no color: follows the theme
};

export interface Clipboard {
  nodes: OnopsNode[];
  links: OnopsLink[];
}

interface Snapshot {
  nodes: OnopsNode[];
  links: OnopsLink[];
  selection: SelectionItem[];
}

const HISTORY_LIMIT = 100;

export interface TopologyState {
  name: string;
  filePath: string | null;
  /** Bumped when a document is opened or a new one started — not on save,
   *  so the canvas can refit for a new document without resetting the view
   *  when an unsaved one gets a path. */
  loadSeq: number;
  dirty: boolean;
  nodes: OnopsNode[];
  links: OnopsLink[];
  selection: SelectionItem[];
  toolMode: ToolMode;
  /** When toolMode === "link", the node id chosen as the first endpoint
   *  while waiting for the user's second click. */
  linkSourceId: string | null;
  /** In-memory clipboard for copy/cut/paste of selected nodes (and any
   *  links wholly between them). Cleared on app reload. */
  clipboard: Clipboard | null;
  /** Undo stack (most recent at the end). Each entry is the pre-state of
   *  one discrete mutation. Drag is one entry per gesture (snapshotted at
   *  drag-start by the canvas, not per frame). */
  past: Snapshot[];
  /** Redo stack. Cleared by any new discrete mutation. */
  future: Snapshot[];
  /** Latest structured warnings returned by the sidecar's /topology
   *  validation. Drives readiness badges and the validation panel. */
  backendWarnings: TopologyWarning[];
  setBackendWarnings(warnings: TopologyWarning[]): void;
  /** Set when the document was imported from a GNS3 project (and kept
   *  through save/load), so the app can show live node state. */
  gns3Link: Gns3Link | null;
  /** `gns3.baseline` as read from the opened file: what the canvas and GNS3
   *  last agreed on (see gns3/gns3Sync.ts). Written back on save until the
   *  sync has a newer one. */
  savedGns3Baseline: unknown;

  // bulk operations
  newProject(): void;
  loadFromJSON(doc: unknown, filePath: string | null): void;
  /** Replace nodes/links (and optionally name) atomically as one history
   *  entry. Used by the agent's generate_topology tool. */
  replaceTopology(nodes: OnopsNode[], links: OnopsLink[], name?: string): void;
  /** Add nodes and links in one history entry. Used by the agent for
   *  incremental edits so each tool call is a single undo step. */
  addNodesAndLinks(nodes: OnopsNode[], links: OnopsLink[]): void;
  /** Re-run automatic layout on the current nodes as one history entry.
   *  Same logic the agent's `relayout` tool uses, exposed for the command
   *  palette. No-op when there are no nodes. */
  relayout(direction?: LayoutDirection): void;
  toJSON(): unknown;
  setFilePath(path: string): void;
  setName(name: string): void;
  markClean(): void;
  /** Replace nodes and links with a merge of the GNS3 project's current
   *  state (see gns3/gns3Sync.ts), restarting undo history. */
  applyGns3Refresh(nodes: OnopsNode[], links: OnopsLink[]): void;
  /** History-free link patch, for values the GNS3 sync fills in. */
  patchLink(id: string, patch: Partial<OnopsLink>): void;

  // mutations
  addNode(node: OnopsNode): void;
  updateNode(id: string, patch: Partial<OnopsNode>): void;
  updateNetops(
    id: string,
    patch: Partial<NetopsConfig>,
    opts?: { recordHistory?: boolean } & EditOpts,
  ): void;
  updateShape(id: string, patch: Partial<OnopsShape>, opts?: EditOpts): void;
  removeNode(id: string): void;
  /** Remove nodes and links atomically as ONE history entry. Removing a
   *  node also removes its incident links. Used by the agent's remove_items
   *  tool. No-op (no history entry) when both lists are empty. */
  removeNodesAndLinks(nodeIds: string[], linkIds: string[]): void;
  addShape(
    kind: ShapeKind,
    x: number,
    y: number,
    opts?: { width?: number; height?: number; centered?: boolean },
  ): string;

  addLink(link: OnopsLink): void;
  updateLink(id: string, patch: Partial<OnopsLink>, opts?: EditOpts): void;
  removeLink(id: string): void;

  setSelection(items: SelectionItem[]): void;
  selectOne(item: SelectionItem | null): void;
  toggleSelection(item: SelectionItem): void;
  clearSelection(): void;
  removeSelected(): void;
  /** Move a shape forward (toward the top) or back (toward the bottom). */
  reorderNode(id: string, dir: "front" | "back" | "forward" | "backward"): void;

  /** Push a history entry for the current state. Call BEFORE applying a
   *  discrete change. External callers use this to bracket transactional
   *  edits (e.g., node drag — pushed once at drag-start). */
  beginHistoryEntry(): void;
  undo(): void;
  redo(): void;
  selectAll(): void;
  /** Move every selected node by dx/dy (flow units). Records one history
   *  entry per call. */
  nudgeSelection(dx: number, dy: number): void;

  copySelection(): void;
  cutSelection(): void;
  /** Paste the clipboard. If `at` is given, the clipboard bbox top-left
   *  lands at `at` (flow coords). If null, paste at +20/+20 from origin. */
  pasteClipboard(at: { x: number; y: number } | null): void;
  /** Copy-then-paste at +20/+20, leaving the clipboard untouched. */
  duplicateSelection(): void;

  setToolMode(mode: ToolMode): void;
  setLinkSource(id: string | null): void;
  clearLinkSource(): void;
}

function genId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function readShape(raw: any): OnopsShape | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const kind = raw.kind;
  if (kind !== "rect" && kind !== "circle" && kind !== "text") return undefined;
  const def = SHAPE_DEFAULTS[kind as ShapeKind];
  return {
    kind: kind as ShapeKind,
    width: typeof raw.width === "number" ? raw.width : def.width,
    height: typeof raw.height === "number" ? raw.height : def.height,
    fill: typeof raw.fill === "string" ? raw.fill : def.fill,
    fillOpacity: typeof raw.fillOpacity === "number" ? raw.fillOpacity : def.fillOpacity,
    stroke: typeof raw.stroke === "string" ? raw.stroke : def.stroke,
    strokeOpacity: typeof raw.strokeOpacity === "number" ? raw.strokeOpacity : def.strokeOpacity,
    strokeWidth: typeof raw.strokeWidth === "number" ? raw.strokeWidth : def.strokeWidth,
    text: typeof raw.text === "string" ? raw.text : def.text,
    fontSize: typeof raw.fontSize === "number" ? raw.fontSize : def.fontSize,
    color: typeof raw.color === "string" ? raw.color : def.color,
  };
}

function readNode(raw: any): OnopsNode | null {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.id ?? raw.node_id ?? genId();
  const name = raw.name ?? "(unnamed)";
  const shape = readShape(raw.shape);
  const gns3 =
    !shape && raw.gns3 && typeof raw.gns3 === "object" && typeof raw.gns3.node_id === "string"
      ? (raw.gns3 as Gns3NodeMeta)
      : undefined;
  const kind =
    raw.kind ??
    (shape ? shapeKindToNodeKind(shape.kind) : inferKindFromNodeType(raw.node_type));
  return {
    id,
    name,
    kind,
    node_type: raw.node_type ?? (shape ? "annotation" : "router"),
    x: typeof raw.x === "number" ? raw.x : 0,
    y: typeof raw.y === "number" ? raw.y : 0,
    netops: shape ? undefined : raw.netops,
    shape,
    ...(gns3 ? { gns3 } : {}),
  };
}

function readGns3Link(raw: any): Gns3Link | null {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.server_url !== "string" || typeof raw.project_id !== "string") return null;
  return {
    server_url: raw.server_url,
    project_id: raw.project_id,
    ...(typeof raw.project_name === "string" ? { project_name: raw.project_name } : {}),
  };
}

function shapeKindToNodeKind(k: ShapeKind): string {
  return k === "text" ? "text" : `shape-${k}`;
}

function inferKindFromNodeType(nodeType: string | undefined): string {
  switch (nodeType) {
    case "ethernet_switch":
      return "switch";
    case "multilayer_switch":
      return "multilayer_switch";
    case "vpcs":
      return "vpcs";
    case "cloud":
      return "cloud";
    case "nat":
      return "nat";
    case "firewall":
      return "firewall";
    case "hub":
    case "ethernet_hub":
      return "hub";
    default:
      return "router";
  }
}

function readLink(raw: any): OnopsLink | null {
  if (!raw || typeof raw !== "object") return null;
  // Native .onops format
  if (raw.source && raw.target) {
    return {
      id: raw.id ?? raw.link_id ?? genId(),
      source: raw.source,
      target: raw.target,
      source_handle: raw.source_handle,
      target_handle: raw.target_handle,
      source_interface: raw.source_interface,
      target_interface: raw.target_interface,
      source_port: raw.source_port,
      target_port: raw.target_port,
      ...(typeof raw.gns3_link_id === "string" ? { gns3_link_id: raw.gns3_link_id } : {}),
    };
  }
  // Legacy GNS3 .gns3 format: { link_id, nodes: [{node_id, port_number}, ...] }
  if (Array.isArray(raw.nodes) && raw.nodes.length === 2) {
    const [a, b] = raw.nodes;
    return {
      id: raw.link_id ?? genId(),
      source: a.node_id,
      target: b.node_id,
      source_port: a.port_number,
      target_port: b.port_number,
    };
  }
  return null;
}

let baselineProvider: (() => unknown) | null = null;

/** Let the GNS3 sync supply the baseline saved with a GNS3-linked file. */
export function setGns3BaselineProvider(fn: () => unknown): void {
  baselineProvider = fn;
}

function withBaseline(b: unknown): { baseline?: unknown } {
  return b ? { baseline: b } : {};
}

/** Nodes and links of an `.onops` document, as the store holds them. */
export function parseDocument(doc: unknown): { nodes: OnopsNode[]; links: OnopsLink[] } {
  const topo = (doc as any)?.topology ?? {};
  const nodes = (topo.nodes ?? [])
    .map(readNode)
    .filter((n: OnopsNode | null): n is OnopsNode => n !== null);
  const links = (topo.links ?? [])
    .map(readLink)
    .filter((l: OnopsLink | null): l is OnopsLink => l !== null);
  return { nodes, links };
}

export function isShapeNode(n: OnopsNode): boolean {
  return !!n.shape;
}

/** Walk `links` in order and bump any interface name that would collide with
 *  one already in use on the same node. Earlier links keep their names; later
 *  collisions are renamed via `nextInterfaceName` against the target node's
 *  vendor convention. Used by addLink/updateLink, vendor rederive, and JSON
 *  load so the invariant "an interface name appears at most once per node"
 *  holds centrally. */
function dedupeLinkInterfaces(nodes: OnopsNode[], links: OnopsLink[]): OnopsLink[] {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const takenByNode = new Map<string, string[]>();
  const bucket = (id: string): string[] => {
    let arr = takenByNode.get(id);
    if (!arr) {
      arr = [];
      takenByNode.set(id, arr);
    }
    return arr;
  };
  return links.map((l) => {
    const out = { ...l };
    if (out.source_interface) {
      const taken = bucket(out.source);
      if (taken.includes(out.source_interface)) {
        const vendor = nodeById.get(out.source)?.netops?.vendor ?? "fake";
        out.source_interface = nextInterfaceName(vendor, taken);
      }
      taken.push(out.source_interface);
    }
    if (out.target_interface) {
      const taken = bucket(out.target);
      if (taken.includes(out.target_interface)) {
        const vendor = nodeById.get(out.target)?.netops?.vendor ?? "fake";
        out.target_interface = nextInterfaceName(vendor, taken);
      }
      taken.push(out.target_interface);
    }
    return out;
  });
}

/** Edits that arrive as a stream (typing in an Inspector field, dragging a
 *  slider or colour picker) pass a `coalesceKey` naming the field; repeated
 *  edits with the same key, each within COALESCE_MS of the last, share one
 *  undo entry instead of recording one per keystroke. */
export interface EditOpts {
  coalesceKey?: string;
}
const COALESCE_MS = 1500;

export const useTopology = create<TopologyState>((set, get) => {
  let lastCoalesce: { key: string; at: number } | null = null;

  /** Capture current state into past, clear future, cap at HISTORY_LIMIT.
   *  Called at the top of every discrete mutation. */
  function recordHistory(coalesceKey?: string) {
    const now = Date.now();
    if (
      coalesceKey &&
      lastCoalesce &&
      lastCoalesce.key === coalesceKey &&
      now - lastCoalesce.at < COALESCE_MS
    ) {
      lastCoalesce.at = now;
      return;
    }
    lastCoalesce = coalesceKey ? { key: coalesceKey, at: now } : null;
    const s = get();
    const entry: Snapshot = {
      nodes: s.nodes.slice(),
      links: s.links.slice(),
      selection: s.selection.slice(),
    };
    const past = s.past.length >= HISTORY_LIMIT
      ? s.past.slice(s.past.length - HISTORY_LIMIT + 1)
      : s.past.slice();
    past.push(entry);
    set({ past, future: [] });
  }

  return {
  name: "Untitled",
  filePath: null,
  loadSeq: 0,
  dirty: false,
  nodes: [],
  links: [],
  selection: [],
  toolMode: "select",
  linkSourceId: null,
  clipboard: null,
  past: [],
  future: [],
  backendWarnings: [],
  gns3Link: null,
  savedGns3Baseline: null,

  setBackendWarnings(warnings) {
    set({ backendWarnings: warnings });
  },

  newProject() {
    set((s) => ({
      name: "Untitled",
      filePath: null,
      loadSeq: s.loadSeq + 1,
      dirty: false,
      gns3Link: null,
      savedGns3Baseline: null,
      nodes: [],
      links: [],
      selection: [],
      linkSourceId: null,
      past: [],
      future: [],
    }));
  },

  loadFromJSON(doc: unknown, filePath: string | null) {
    const d: any = doc ?? {};
    const { nodes, links: rawLinks } = parseDocument(d);
    const links = dedupeLinkInterfaces(nodes, rawLinks);
    set((s) => ({
      name: d.name ?? "Untitled",
      filePath,
      loadSeq: s.loadSeq + 1,
      dirty: false,
      gns3Link: readGns3Link(d.gns3),
      savedGns3Baseline: d.gns3?.baseline ?? null,
      nodes,
      links,
      selection: [],
      linkSourceId: null,
      past: [],
      future: [],
    }));
  },

  replaceTopology(nodes, links, name) {
    recordHistory();
    set((s) => ({
      name: name ?? s.name,
      nodes,
      links: dedupeLinkInterfaces(nodes, links),
      selection: [],
      linkSourceId: null,
      dirty: true,
    }));
  },

  addNodesAndLinks(nodes, links) {
    if (nodes.length === 0 && links.length === 0) return;
    recordHistory();
    set((s) => {
      const allNodes = [...s.nodes, ...nodes];
      const allLinks = dedupeLinkInterfaces(allNodes, [...s.links, ...links]);
      return {
        nodes: allNodes,
        links: allLinks,
        selection: nodes.map((n) => ({ kind: "node" as const, id: n.id })),
        dirty: true,
      };
    });
  },

  relayout(direction = "LR") {
    const s = get();
    if (s.nodes.length === 0) return;
    const laidOut = layoutNodes(s.nodes, s.links, { direction });
    // replaceTopology records one history entry and marks dirty.
    get().replaceTopology(laidOut, s.links);
  },

  toJSON() {
    const s = get();
    return {
      name: s.name,
      version: "0.2.0",
      ...(s.gns3Link
        ? {
            gns3: {
              ...s.gns3Link,
              ...withBaseline(baselineProvider?.() ?? s.savedGns3Baseline),
            },
          }
        : {}),
      topology: {
        nodes: s.nodes.map((n) => ({
          node_id: n.id,
          name: n.name,
          kind: n.kind,
          node_type: n.node_type,
          x: n.x,
          y: n.y,
          ...(n.netops ? { netops: n.netops } : {}),
          ...(n.shape ? { shape: n.shape } : {}),
          ...(n.gns3 ? { gns3: n.gns3 } : {}),
        })),
        links: s.links.map((l) => ({
          link_id: l.id,
          source: l.source,
          target: l.target,
          ...(l.source_handle ? { source_handle: l.source_handle } : {}),
          ...(l.target_handle ? { target_handle: l.target_handle } : {}),
          ...(l.source_interface ? { source_interface: l.source_interface } : {}),
          ...(l.target_interface ? { target_interface: l.target_interface } : {}),
          ...(l.source_port !== undefined ? { source_port: l.source_port } : {}),
          ...(l.target_port !== undefined ? { target_port: l.target_port } : {}),
          ...(l.gns3_link_id ? { gns3_link_id: l.gns3_link_id } : {}),
        })),
      },
    };
  },

  setFilePath(path) {
    set({ filePath: path });
  },
  setName(name) {
    set({ name, dirty: true });
  },
  markClean() {
    set({ dirty: false });
  },

  applyGns3Refresh(nodes, links) {
    set((s) => {
      const nodeIds = new Set(nodes.map((n) => n.id));
      const linkIds = new Set(links.map((l) => l.id));
      return {
        nodes,
        links,
        selection: s.selection.filter((sel) =>
          sel.kind === "node" ? nodeIds.has(sel.id) : linkIds.has(sel.id),
        ),
        linkSourceId: null,
        // Undo across a refresh would push stale state back to GNS3 (e.g.
        // delete a node someone added in the GNS3 GUI), so history restarts.
        past: [],
        future: [],
        dirty: true,
      };
    });
  },

  patchLink(id, patch) {
    set((s) => ({
      links: s.links.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      dirty: true,
    }));
  },

  addNode(node) {
    recordHistory();
    set((s) => ({
      nodes: [...s.nodes, node],
      dirty: true,
      selection: [{ kind: "node", id: node.id }],
    }));
  },
  /** History-free fast path — used by node drags (called every frame) and
   *  by drag-end position commits. Discrete callers (Inspector rename)
   *  should call `beginHistoryEntry()` first. */
  updateNode(id, patch) {
    set((s) => ({
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
      dirty: true,
    }));
  },
  updateNetops(id, patch, opts) {
    if (opts?.recordHistory !== false) recordHistory(opts?.coalesceKey);
    set((s) => {
      const target = s.nodes.find((n) => n.id === id);
      const oldVendor = target?.netops?.vendor ?? "fake";
      const newVendor = patch.vendor ?? oldVendor;
      // GNS3 nodes carry the real interface names from the server, so a
      // vendor change must not rewrite them to another naming convention.
      const vendorChanged = newVendor !== oldVendor && !target?.gns3;
      const newNodes = s.nodes.map((n) =>
        n.id === id
          ? {
              ...n,
              netops: { vendor: "fake", mgmt_ip: "", ...(n.netops ?? {}), ...patch },
            }
          : n,
      );
      // When a node's vendor changes, re-derive interface names on every
      // link that touches it — but only if the name parses cleanly with the
      // old vendor's convention (meaning it looks auto-generated). User-
      // edited names are left alone. Then dedupe so rederived names that
      // happen to collide get bumped.
      const rederived = vendorChanged
        ? s.links.map((l) => {
            const out = { ...l };
            if (l.source === id && l.source_interface) {
              out.source_interface = rederiveInterfaceName(
                oldVendor,
                newVendor,
                l.source_interface,
              );
            }
            if (l.target === id && l.target_interface) {
              out.target_interface = rederiveInterfaceName(
                oldVendor,
                newVendor,
                l.target_interface,
              );
            }
            return out;
          })
        : s.links;
      return {
        nodes: newNodes,
        links: vendorChanged ? dedupeLinkInterfaces(newNodes, rederived) : rederived,
        dirty: true,
      };
    });
  },
  updateShape(id, patch, opts) {
    recordHistory(opts?.coalesceKey);
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === id && n.shape ? { ...n, shape: { ...n.shape, ...patch } } : n,
      ),
      dirty: true,
    }));
  },
  removeNode(id) {
    recordHistory();
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== id),
      links: s.links.filter((l) => l.source !== id && l.target !== id),
      dirty: true,
      selection: s.selection.filter((sel) => !(sel.kind === "node" && sel.id === id)),
    }));
  },
  addShape(kind, x, y, opts) {
    recordHistory();
    const id = genId();
    const def = SHAPE_DEFAULTS[kind];
    const shape: OnopsShape = {
      ...def,
      width: opts?.width ?? def.width,
      height: opts?.height ?? def.height,
    };
    const centered = opts?.centered ?? true;
    set((s) => ({
      nodes: [
        ...s.nodes,
        {
          id,
          name: kind === "text" ? "Text" : `${kind} ${s.nodes.filter((n) => n.shape?.kind === kind).length + 1}`,
          kind: shapeKindToNodeKind(kind),
          node_type: "annotation",
          x: centered ? x - shape.width / 2 : x,
          y: centered ? y - shape.height / 2 : y,
          shape,
        },
      ],
      dirty: true,
      selection: [{ kind: "node", id }],
    }));
    return id;
  },

  addLink(link) {
    recordHistory();
    set((s) => ({
      links: dedupeLinkInterfaces(s.nodes, [...s.links, link]),
      dirty: true,
    }));
  },
  updateLink(id, patch, opts) {
    recordHistory(opts?.coalesceKey);
    set((s) => ({
      links: dedupeLinkInterfaces(
        s.nodes,
        s.links.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      ),
      dirty: true,
    }));
  },
  removeLink(id) {
    recordHistory();
    set((s) => ({
      links: s.links.filter((l) => l.id !== id),
      dirty: true,
      selection: s.selection.filter((sel) => !(sel.kind === "edge" && sel.id === id)),
    }));
  },

  setSelection(items) {
    set({ selection: items });
  },
  selectOne(item) {
    set({ selection: item ? [item] : [] });
  },
  toggleSelection(item) {
    set((s) => {
      const exists = s.selection.some(
        (sel) => sel.kind === item.kind && sel.id === item.id,
      );
      return {
        selection: exists
          ? s.selection.filter((sel) => !(sel.kind === item.kind && sel.id === item.id))
          : [...s.selection, item],
      };
    });
  },
  clearSelection() {
    set({ selection: [] });
  },
  removeNodesAndLinks(nodeIds, linkIds) {
    if (nodeIds.length === 0 && linkIds.length === 0) return;
    recordHistory();
    set((s) => {
      const nIds = new Set(nodeIds);
      const lIds = new Set(linkIds);
      const links = s.links.filter(
        (l) => !lIds.has(l.id) && !nIds.has(l.source) && !nIds.has(l.target),
      );
      const liveLinkIds = new Set(links.map((l) => l.id));
      return {
        nodes: s.nodes.filter((n) => !nIds.has(n.id)),
        links,
        selection: s.selection.filter((sel) =>
          sel.kind === "node" ? !nIds.has(sel.id) : liveLinkIds.has(sel.id),
        ),
        dirty: true,
      };
    });
  },

  removeSelected() {
    const sel = get().selection;
    if (sel.length === 0) return;
    get().removeNodesAndLinks(
      sel.filter((x) => x.kind === "node").map((x) => x.id),
      sel.filter((x) => x.kind === "edge").map((x) => x.id),
    );
  },

  setToolMode(mode) {
    set((s) => ({
      toolMode: mode,
      // Drop any pending link-source when leaving link mode.
      linkSourceId: mode === "link" ? s.linkSourceId : null,
      // Entering link mode closes the inspector so it can't cover devices.
      ...(mode === "link" && s.toolMode !== "link" ? { selection: [] } : {}),
    }));
  },

  setLinkSource(id) {
    set({ linkSourceId: id });
  },

  clearLinkSource() {
    set({ linkSourceId: null });
  },

  reorderNode(id, dir) {
    recordHistory();
    set((s) => {
      const idx = s.nodes.findIndex((n) => n.id === id);
      if (idx < 0) return {} as any;
      const next = s.nodes.slice();
      const [item] = next.splice(idx, 1);
      let target: number;
      if (dir === "front") target = next.length;
      else if (dir === "back") target = 0;
      else if (dir === "forward") target = Math.min(next.length, idx + 1);
      else target = Math.max(0, idx - 1);
      next.splice(target, 0, item);
      return { nodes: next, dirty: true };
    });
  },

  beginHistoryEntry() {
    recordHistory();
  },

  undo() {
    lastCoalesce = null;
    const s = get();
    if (s.past.length === 0) return;
    const prev = s.past[s.past.length - 1];
    const past = s.past.slice(0, -1);
    const current: Snapshot = {
      nodes: s.nodes.slice(),
      links: s.links.slice(),
      selection: s.selection.slice(),
    };
    const future = s.future.slice();
    future.push(current);
    set({
      nodes: prev.nodes,
      links: prev.links,
      selection: prev.selection,
      past,
      future,
      dirty: true,
    });
  },

  redo() {
    lastCoalesce = null;
    const s = get();
    if (s.future.length === 0) return;
    const next = s.future[s.future.length - 1];
    const future = s.future.slice(0, -1);
    const current: Snapshot = {
      nodes: s.nodes.slice(),
      links: s.links.slice(),
      selection: s.selection.slice(),
    };
    const past = s.past.slice();
    past.push(current);
    set({
      nodes: next.nodes,
      links: next.links,
      selection: next.selection,
      past,
      future,
      dirty: true,
    });
  },

  selectAll() {
    const s = get();
    const sel: SelectionItem[] = [
      ...s.nodes.map((n) => ({ kind: "node" as const, id: n.id })),
      ...s.links.map((l) => ({ kind: "edge" as const, id: l.id })),
    ];
    set({ selection: sel });
  },

  nudgeSelection(dx, dy) {
    const s = get();
    const ids = new Set(s.selection.filter((x) => x.kind === "node").map((x) => x.id));
    if (ids.size === 0) return;
    recordHistory();
    set({
      nodes: s.nodes.map((n) =>
        ids.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n,
      ),
      dirty: true,
    });
  },

  copySelection() {
    const s = get();
    const ids = new Set(s.selection.filter((x) => x.kind === "node").map((x) => x.id));
    if (ids.size === 0) return;
    const nodes = s.nodes.filter((n) => ids.has(n.id)).map(cloneNode);
    const links = s.links
      .filter((l) => ids.has(l.source) && ids.has(l.target))
      .map((l) => ({ ...l }));
    set({ clipboard: { nodes, links } });
  },

  cutSelection() {
    get().copySelection();
    get().removeSelected();
  },

  pasteClipboard(at) {
    const s = get();
    const clip = s.clipboard;
    if (!clip || clip.nodes.length === 0) return;
    recordHistory();
    const offset = computePasteOffset(clip.nodes, at);
    const { nodes: newNodes, links: newLinks } = instantiateClipboard(
      clip,
      offset,
      s.nodes,
    );
    set({
      nodes: [...s.nodes, ...newNodes],
      links: [...s.links, ...newLinks],
      selection: newNodes.map((n) => ({ kind: "node", id: n.id })),
      dirty: true,
    });
  },

  duplicateSelection() {
    const s = get();
    const ids = new Set(s.selection.filter((x) => x.kind === "node").map((x) => x.id));
    if (ids.size === 0) return;
    recordHistory();
    const srcNodes = s.nodes.filter((n) => ids.has(n.id));
    const srcLinks = s.links.filter((l) => ids.has(l.source) && ids.has(l.target));
    const snapshot: Clipboard = {
      nodes: srcNodes.map(cloneNode),
      links: srcLinks.map((l) => ({ ...l })),
    };
    const offset = { dx: 20, dy: 20 };
    const { nodes: newNodes, links: newLinks } = instantiateClipboard(
      snapshot,
      offset,
      s.nodes,
    );
    set({
      nodes: [...s.nodes, ...newNodes],
      links: [...s.links, ...newLinks],
      selection: newNodes.map((n) => ({ kind: "node", id: n.id })),
      dirty: true,
    });
  },
  };
});

function cloneNode(n: OnopsNode): OnopsNode {
  return {
    ...n,
    netops: n.netops ? { ...n.netops, tags: n.netops.tags ? [...n.netops.tags] : undefined } : undefined,
    shape: n.shape ? { ...n.shape } : undefined,
  };
}

function computePasteOffset(
  nodes: OnopsNode[],
  at: { x: number; y: number } | null,
): { dx: number; dy: number } {
  if (!at) return { dx: 20, dy: 20 };
  let minX = Infinity;
  let minY = Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
  }
  if (!isFinite(minX) || !isFinite(minY)) return { dx: 20, dy: 20 };
  return { dx: at.x - minX, dy: at.y - minY };
}

/** Clone clipboard contents with fresh ids, remap link endpoints, and
 *  rename nodes so they don't collide with existing ones. */
function instantiateClipboard(
  clip: Clipboard,
  offset: { dx: number; dy: number },
  existing: OnopsNode[],
): { nodes: OnopsNode[]; links: OnopsLink[] } {
  const usedNames = new Set(existing.map((n) => n.name));
  const idMap = new Map<string, string>();
  const nodes: OnopsNode[] = clip.nodes.map((src) => {
    const newId = genId();
    idMap.set(src.id, newId);
    const name = uniqueName(src.name, usedNames);
    usedNames.add(name);
    // A pasted copy is a new node, not the GNS3 node it was copied from: it
    // keeps only the template, so on a GNS3-linked canvas it's created
    // there as a fresh node of the same kind.
    const { gns3, ...rest } = cloneNode(src);
    return {
      ...rest,
      ...(gns3?.template_id
        ? {
            gns3: {
              project_id: gns3.project_id,
              node_id: "",
              template_id: gns3.template_id,
              template_name: gns3.template_name,
              ...(gns3.ports ? { ports: gns3.ports } : {}),
            },
          }
        : {}),
      id: newId,
      name,
      x: src.x + offset.dx,
      y: src.y + offset.dy,
    };
  });
  const links: OnopsLink[] = clip.links
    .map((l) => {
      const src = idMap.get(l.source);
      const tgt = idMap.get(l.target);
      if (!src || !tgt) return null;
      const { gns3_link_id: _g, ...rest } = l;
      return { ...rest, id: genId(), source: src, target: tgt };
    })
    .filter((l): l is OnopsLink => l !== null);
  return { nodes, links };
}

function uniqueName(base: string, used: Set<string>): string {
  if (!used.has(base)) return base;
  // Split trailing digits so "Router3" -> stem "Router", num 3, then try 4, 5...
  const m = base.match(/^(.*?)(\d+)$/);
  const stem = m ? m[1] : base;
  let n = m ? parseInt(m[2], 10) + 1 : 2;
  while (used.has(`${stem}${n}`)) n += 1;
  return `${stem}${n}`;
}

export { genId };

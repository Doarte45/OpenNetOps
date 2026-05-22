import { create } from "zustand";
import { rederiveInterfaceName } from "./interfaces";

export interface NetopsConfig {
  vendor: string;
  mgmt_ip: string;
  mgmt_port?: number;
  credential_ref?: string;
  tags?: string[];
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
  text: { kind: "text", width: 160, height: 32, text: "Text", fontSize: 16, color: "#e6e6e6" },
};

interface TopologyState {
  name: string;
  filePath: string | null;
  dirty: boolean;
  nodes: OnopsNode[];
  links: OnopsLink[];
  selection: SelectionItem[];
  toolMode: ToolMode;
  /** When toolMode === "link", the node id chosen as the first endpoint
   *  while waiting for the user's second click. */
  linkSourceId: string | null;

  // bulk operations
  newProject(): void;
  loadFromJSON(doc: unknown, filePath: string | null): void;
  toJSON(): unknown;
  setFilePath(path: string): void;
  setName(name: string): void;
  markClean(): void;

  // mutations
  addNode(node: OnopsNode): void;
  updateNode(id: string, patch: Partial<OnopsNode>): void;
  updateNetops(id: string, patch: Partial<NetopsConfig>): void;
  updateShape(id: string, patch: Partial<OnopsShape>): void;
  removeNode(id: string): void;
  addShape(
    kind: ShapeKind,
    x: number,
    y: number,
    opts?: { width?: number; height?: number; centered?: boolean },
  ): string;

  addLink(link: OnopsLink): void;
  updateLink(id: string, patch: Partial<OnopsLink>): void;
  removeLink(id: string): void;

  setSelection(items: SelectionItem[]): void;
  selectOne(item: SelectionItem | null): void;
  toggleSelection(item: SelectionItem): void;
  clearSelection(): void;
  removeSelected(): void;
  /** Move a shape forward (toward the top) or back (toward the bottom). */
  reorderNode(id: string, dir: "front" | "back" | "forward" | "backward"): void;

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

export function isShapeNode(n: OnopsNode): boolean {
  return !!n.shape;
}

export const useTopology = create<TopologyState>((set, get) => ({
  name: "Untitled",
  filePath: null,
  dirty: false,
  nodes: [],
  links: [],
  selection: [],
  toolMode: "select",
  linkSourceId: null,

  newProject() {
    set({
      name: "Untitled",
      filePath: null,
      dirty: false,
      nodes: [],
      links: [],
      selection: [],
      linkSourceId: null,
    });
  },

  loadFromJSON(doc: unknown, filePath: string | null) {
    const d: any = doc ?? {};
    const topo = d.topology ?? {};
    const nodes = (topo.nodes ?? [])
      .map(readNode)
      .filter((n: OnopsNode | null): n is OnopsNode => n !== null);
    const links = (topo.links ?? [])
      .map(readLink)
      .filter((l: OnopsLink | null): l is OnopsLink => l !== null);
    set({
      name: d.name ?? "Untitled",
      filePath,
      dirty: false,
      nodes,
      links,
      selection: [],
      linkSourceId: null,
    });
  },

  toJSON() {
    const s = get();
    return {
      name: s.name,
      version: "0.2.0",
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

  addNode(node) {
    set((s) => ({
      nodes: [...s.nodes, node],
      dirty: true,
      selection: [{ kind: "node", id: node.id }],
    }));
  },
  updateNode(id, patch) {
    set((s) => ({
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
      dirty: true,
    }));
  },
  updateNetops(id, patch) {
    set((s) => {
      const target = s.nodes.find((n) => n.id === id);
      const oldVendor = target?.netops?.vendor ?? "fake";
      const newVendor = patch.vendor ?? oldVendor;
      const vendorChanged = newVendor !== oldVendor;
      return {
        nodes: s.nodes.map((n) =>
          n.id === id
            ? {
                ...n,
                netops: { vendor: "fake", mgmt_ip: "", ...(n.netops ?? {}), ...patch },
              }
            : n,
        ),
        // When a node's vendor changes, re-derive interface names on every
        // link that touches it — but only if the name parses cleanly with the
        // old vendor's convention (meaning it looks auto-generated). User-
        // edited names are left alone.
        links: vendorChanged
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
          : s.links,
        dirty: true,
      };
    });
  },
  updateShape(id, patch) {
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === id && n.shape ? { ...n, shape: { ...n.shape, ...patch } } : n,
      ),
      dirty: true,
    }));
  },
  removeNode(id) {
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== id),
      links: s.links.filter((l) => l.source !== id && l.target !== id),
      dirty: true,
      selection: s.selection.filter((sel) => !(sel.kind === "node" && sel.id === id)),
    }));
  },
  addShape(kind, x, y, opts) {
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
    set((s) => ({ links: [...s.links, link], dirty: true }));
  },
  updateLink(id, patch) {
    set((s) => ({
      links: s.links.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      dirty: true,
    }));
  },
  removeLink(id) {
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
  removeSelected() {
    const sel = get().selection;
    if (sel.length === 0) return;
    set((s) => {
      const nodeIds = new Set(sel.filter((x) => x.kind === "node").map((x) => x.id));
      const edgeIds = new Set(sel.filter((x) => x.kind === "edge").map((x) => x.id));
      return {
        nodes: s.nodes.filter((n) => !nodeIds.has(n.id)),
        links: s.links.filter(
          (l) => !edgeIds.has(l.id) && !nodeIds.has(l.source) && !nodeIds.has(l.target),
        ),
        selection: [],
        dirty: true,
      };
    });
  },

  setToolMode(mode) {
    set((s) => ({
      toolMode: mode,
      // Drop any pending link-source when leaving link mode.
      linkSourceId: mode === "link" ? s.linkSourceId : null,
    }));
  },

  setLinkSource(id) {
    set({ linkSourceId: id });
  },

  clearLinkSource() {
    set({ linkSourceId: null });
  },

  reorderNode(id, dir) {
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
}));

export { genId };

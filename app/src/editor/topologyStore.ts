import { create } from "zustand";
import { rederiveInterfaceName } from "./interfaces";

export interface NetopsConfig {
  vendor: string;
  mgmt_ip: string;
  mgmt_port?: number;
  credential_ref?: string;
  tags?: string[];
}

export interface OnopsNode {
  id: string;
  name: string;
  kind: string; // SymbolKind.kind
  node_type: string;
  x: number;
  y: number;
  netops?: NetopsConfig;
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

export type Selection =
  | { kind: "node"; id: string }
  | { kind: "edge"; id: string }
  | null;

interface TopologyState {
  name: string;
  filePath: string | null;
  dirty: boolean;
  nodes: OnopsNode[];
  links: OnopsLink[];
  selection: Selection;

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
  removeNode(id: string): void;

  addLink(link: OnopsLink): void;
  updateLink(id: string, patch: Partial<OnopsLink>): void;
  removeLink(id: string): void;

  select(selection: Selection): void;
}

function genId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function readNode(raw: any): OnopsNode | null {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.id ?? raw.node_id ?? genId();
  const name = raw.name ?? "(unnamed)";
  const kind = raw.kind ?? inferKindFromNodeType(raw.node_type);
  return {
    id,
    name,
    kind,
    node_type: raw.node_type ?? "router",
    x: typeof raw.x === "number" ? raw.x : 0,
    y: typeof raw.y === "number" ? raw.y : 0,
    netops: raw.netops,
  };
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

export const useTopology = create<TopologyState>((set, get) => ({
  name: "Untitled",
  filePath: null,
  dirty: false,
  nodes: [],
  links: [],
  selection: null,

  newProject() {
    set({
      name: "Untitled",
      filePath: null,
      dirty: false,
      nodes: [],
      links: [],
      selection: null,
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
      selection: null,
    });
  },

  toJSON() {
    const s = get();
    return {
      name: s.name,
      version: "0.1.0",
      topology: {
        nodes: s.nodes.map((n) => ({
          node_id: n.id,
          name: n.name,
          kind: n.kind,
          node_type: n.node_type,
          x: n.x,
          y: n.y,
          ...(n.netops ? { netops: n.netops } : {}),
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
    set((s) => ({ nodes: [...s.nodes, node], dirty: true, selection: { kind: "node", id: node.id } }));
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
  removeNode(id) {
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== id),
      links: s.links.filter((l) => l.source !== id && l.target !== id),
      dirty: true,
      selection: s.selection?.id === id ? null : s.selection,
    }));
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
      selection: s.selection?.id === id ? null : s.selection,
    }));
  },

  select(selection) {
    set({ selection });
  },
}));

export { genId };

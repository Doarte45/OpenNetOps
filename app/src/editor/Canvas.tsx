import { useCallback, useEffect, useMemo, useRef } from "react";
import ReactFlow, {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type EdgeChange,
} from "reactflow";
import "reactflow/dist/style.css";
import { DeviceNode, type DeviceNodeData } from "./DeviceNode";
import { DeviceEdge, type DeviceEdgeData } from "./DeviceEdge";
import { PALETTE_DRAG_MIME } from "./NodePalette";
import { symbolByKind } from "./symbols";
import { nextInterfaceName } from "./interfaces";
import { genId, useTopology, type OnopsNode } from "./topologyStore";

const nodeTypes = { device: DeviceNode };
const edgeTypes = { device: DeviceEdge };

interface CanvasProps {
  showInterfaceLabels: boolean;
}

function isConfigured(n: OnopsNode): boolean {
  if (!n.netops) return false;
  if (!n.netops.vendor) return false;
  if (n.netops.vendor === "fake") return true; // fake doesn't need an IP
  return !!n.netops.mgmt_ip;
}

function CanvasInner({ showInterfaceLabels }: CanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const rf = useReactFlow();

  const nodes = useTopology((s) => s.nodes);
  const links = useTopology((s) => s.links);
  const selection = useTopology((s) => s.selection);

  const addNode = useTopology((s) => s.addNode);
  const updateNode = useTopology((s) => s.updateNode);
  const removeNode = useTopology((s) => s.removeNode);
  const addLink = useTopology((s) => s.addLink);
  const removeLink = useTopology((s) => s.removeLink);
  const select = useTopology((s) => s.select);

  const rfNodes: Node<DeviceNodeData>[] = useMemo(
    () =>
      nodes.map((n) => ({
        id: n.id,
        type: "device",
        position: { x: n.x, y: n.y },
        data: { name: n.name, kind: n.kind, configured: isConfigured(n) },
        selected: selection?.kind === "node" && selection.id === n.id,
      })),
    [nodes, selection],
  );

  const rfEdges: Edge<DeviceEdgeData>[] = useMemo(() => {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Group links by source-handle and target-handle so we can spread their
    // labels along the handle's perpendicular axis. Within each group, sort
    // by the position of the OTHER endpoint along that axis — so sibling
    // index 0 is the link whose far end is leftmost (for top/bottom handles)
    // or topmost (for left/right handles), making label order match the
    // visual fan-out.
    const handleKey = (nodeId: string, handle: string | undefined) =>
      `${nodeId}:${handle ?? "_"}`;
    const sortAxisFor = (handle: string | undefined): "x" | "y" =>
      handle === "l" || handle === "r" ? "y" : "x";

    function buildGroups(side: "source" | "target"): Map<string, string[]> {
      const groups = new Map<string, { id: string; sortKey: number }[]>();
      for (const l of links) {
        const myNode = side === "source" ? l.source : l.target;
        const myHandle = side === "source" ? l.source_handle : l.target_handle;
        const otherNode = side === "source" ? l.target : l.source;
        const key = handleKey(myNode, myHandle);
        const other = nodeById.get(otherNode);
        const axis = sortAxisFor(myHandle);
        const sortKey = other ? (axis === "x" ? other.x : other.y) : 0;
        const arr = groups.get(key) ?? [];
        arr.push({ id: l.id, sortKey });
        groups.set(key, arr);
      }
      const out = new Map<string, string[]>();
      for (const [k, arr] of groups) {
        arr.sort((a, b) => a.sortKey - b.sortKey);
        out.set(
          k,
          arr.map((x) => x.id),
        );
      }
      return out;
    }

    const sourceGroups = buildGroups("source");
    const targetGroups = buildGroups("target");

    // Total links touching each node on each side, across all handles —
    // used to hide labels when a node has too many connections to label
    // legibly regardless of which handles the user chose.
    const sourceNodeCounts = new Map<string, number>();
    const targetNodeCounts = new Map<string, number>();
    for (const l of links) {
      sourceNodeCounts.set(l.source, (sourceNodeCounts.get(l.source) ?? 0) + 1);
      targetNodeCounts.set(l.target, (targetNodeCounts.get(l.target) ?? 0) + 1);
    }

    return links.map((l) => {
      const sk = handleKey(l.source, l.source_handle);
      const tk = handleKey(l.target, l.target_handle);
      const sGroup = sourceGroups.get(sk) ?? [];
      const tGroup = targetGroups.get(tk) ?? [];
      return {
        id: l.id,
        type: "device",
        source: l.source,
        target: l.target,
        sourceHandle: l.source_handle,
        targetHandle: l.target_handle,
        selected: selection?.kind === "edge" && selection.id === l.id,
        data: {
          sourceInterface: l.source_interface,
          targetInterface: l.target_interface,
          showLabels: showInterfaceLabels,
          sourceSiblingIndex: sGroup.indexOf(l.id),
          sourceSiblingCount: sGroup.length,
          targetSiblingIndex: tGroup.indexOf(l.id),
          targetSiblingCount: tGroup.length,
          sourceNodeLinkCount: sourceNodeCounts.get(l.source) ?? 0,
          targetNodeLinkCount: targetNodeCounts.get(l.target) ?? 0,
          sourceHandleId: l.source_handle,
          targetHandleId: l.target_handle,
        },
      };
    });
  }, [links, nodes, selection, showInterfaceLabels]);

  // React Flow is "controlled" by us — every position change during a drag
  // must be written back to the store, otherwise the node visually jumps to
  // wherever its last stored position says on the next render.
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      for (const c of changes) {
        if (c.type === "remove") {
          removeNode(c.id);
        } else if (c.type === "select") {
          select(c.selected ? { kind: "node", id: c.id } : null);
        } else if (c.type === "position" && c.position) {
          updateNode(c.id, { x: c.position.x, y: c.position.y });
        }
      }
    },
    [removeNode, select, updateNode],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      for (const c of changes) {
        if (c.type === "remove") removeLink(c.id);
        else if (c.type === "select") select(c.selected ? { kind: "edge", id: c.id } : null);
      }
    },
    [removeLink, select],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      // Auto-assign the next free interface name on each end, using each
      // node's vendor convention. The user can still rename either side in
      // the EdgeInspector.
      const state = useTopology.getState();
      const srcNode = state.nodes.find((n) => n.id === conn.source);
      const tgtNode = state.nodes.find((n) => n.id === conn.target);
      const usedOn = (nodeId: string) =>
        state.links.flatMap((l) => {
          const out: string[] = [];
          if (l.source === nodeId && l.source_interface) out.push(l.source_interface);
          if (l.target === nodeId && l.target_interface) out.push(l.target_interface);
          return out;
        });
      const srcVendor = srcNode?.netops?.vendor ?? "fake";
      const tgtVendor = tgtNode?.netops?.vendor ?? "fake";
      addLink({
        id: genId(),
        source: conn.source,
        target: conn.target,
        source_handle: conn.sourceHandle ?? undefined,
        target_handle: conn.targetHandle ?? undefined,
        source_interface: nextInterfaceName(srcVendor, usedOn(conn.source)),
        target_interface: nextInterfaceName(tgtVendor, usedOn(conn.target)),
      });
    },
    [addLink],
  );

  const onPaneClick = useCallback(() => {
    select(null);
  }, [select]);

  const onDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(PALETTE_DRAG_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    }
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      const kind = e.dataTransfer.getData(PALETTE_DRAG_MIME);
      if (!kind || !wrapperRef.current) return;
      const sym = symbolByKind(kind);
      if (!sym) return;
      const position = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const id = genId();
      const existingCount = useTopology
        .getState()
        .nodes.filter((n) => n.kind === kind).length;
      const baseName = sym.label.replace(/\s+/g, "");
      addNode({
        id,
        name: `${baseName}${existingCount + 1}`,
        kind,
        node_type: sym.nodeType,
        x: position.x - sym.size / 2,
        y: position.y - sym.size / 2,
        netops: { vendor: sym.defaultVendor, mgmt_ip: "" },
      });
    },
    [rf, addNode],
  );

  // Keyboard: Delete removes the current selection.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const target = e.target as HTMLElement | null;
      // Ignore when typing in inputs (Inspector, etc).
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const sel = useTopology.getState().selection;
      if (!sel) return;
      e.preventDefault();
      if (sel.kind === "node") removeNode(sel.id);
      else removeLink(sel.id);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [removeNode, removeLink]);

  return (
    <div ref={wrapperRef} className="canvas-host" onDragOver={onDragOver} onDrop={onDrop}>
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionMode={ConnectionMode.Loose}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onPaneClick={onPaneClick}
        fitView
        fitViewOptions={{ padding: 0.3 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#2a2f36" />
        <Controls />
        <MiniMap
          nodeColor={() => "#1f6feb"}
          maskColor="rgba(13,17,23,0.7)"
          style={{ background: "#161b22" }}
        />
      </ReactFlow>
    </div>
  );
}

export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

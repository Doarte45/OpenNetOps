import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactFlow, {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useStore,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type EdgeChange,
  type ReactFlowState,
} from "reactflow";
import "reactflow/dist/style.css";
import { DeviceNode, type DeviceNodeData } from "./DeviceNode";
import { DeviceEdge, type DeviceEdgeData } from "./DeviceEdge";
import { ShapeNode, type ShapeNodeData } from "./ShapeNode";
import { TextNode, type TextNodeData } from "./TextNode";
import { PALETTE_DRAG_MIME } from "./NodePalette";
import { symbolByKind } from "./symbols";
import { nextInterfaceName } from "./interfaces";
import {
  genId,
  useTopology,
  type SelectionItem,
} from "./topologyStore";
import { CanvasContextMenu, type ContextMenuAction, type ContextMenuTarget } from "./CanvasContextMenu";
import { deriveReadiness } from "./readiness";
import { quickActionsFor } from "../agent/quickActions";
import { registerFitView, registerFocusNodes } from "./canvasBridge";
import { MOD } from "./shortcuts";
import { planFocus, unionBox } from "./focusPlan";
import { prefersReducedMotion } from "../motion";

/** How long an entity-chip pan takes. */
const FOCUS_PAN_MS = 300;

const nodeTypes = {
  device: DeviceNode,
  "shape-rect": ShapeNode,
  "shape-circle": ShapeNode,
  text: TextNode,
};
const edgeTypes = { device: DeviceEdge };

interface CanvasProps {
  showInterfaceLabels: boolean;
  /** Fire-and-forget execution of a quick-action template against a single
   *  device. App.tsx provides the implementation (closes over agent + sidecar)
   *  and is responsible for pushing the synthetic transcript entries. */
  onQuickAction?: (deviceName: string, actionId: string) => void;
}

function CanvasInner({ showInterfaceLabels, onQuickAction }: CanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const rf = useReactFlow();

  const nodes = useTopology((s) => s.nodes);
  const links = useTopology((s) => s.links);
  const selection = useTopology((s) => s.selection);
  const toolMode = useTopology((s) => s.toolMode);
  const backendWarnings = useTopology((s) => s.backendWarnings);

  const addNode = useTopology((s) => s.addNode);
  const updateNode = useTopology((s) => s.updateNode);
  const removeNode = useTopology((s) => s.removeNode);
  const addLink = useTopology((s) => s.addLink);
  const removeLink = useTopology((s) => s.removeLink);
  const setSelection = useTopology((s) => s.setSelection);
  const clearSelection = useTopology((s) => s.clearSelection);
  const removeSelected = useTopology((s) => s.removeSelected);
  const addShape = useTopology((s) => s.addShape);
  const setToolMode = useTopology((s) => s.setToolMode);
  const linkSourceId = useTopology((s) => s.linkSourceId);
  const setLinkSource = useTopology((s) => s.setLinkSource);
  const clearLinkSource = useTopology((s) => s.clearLinkSource);
  const copySelection = useTopology((s) => s.copySelection);
  const cutSelection = useTopology((s) => s.cutSelection);
  const pasteClipboard = useTopology((s) => s.pasteClipboard);
  const duplicateSelection = useTopology((s) => s.duplicateSelection);
  const reorderNode = useTopology((s) => s.reorderNode);
  const hasClipboard = useTopology((s) => s.clipboard !== null);
  const undo = useTopology((s) => s.undo);
  const redo = useTopology((s) => s.redo);
  const selectAll = useTopology((s) => s.selectAll);
  const nudgeSelection = useTopology((s) => s.nudgeSelection);
  const beginHistoryEntry = useTopology((s) => s.beginHistoryEntry);

  // Right-click context menu. Coordinates: x/y are in screen (viewport) space
  // for absolute positioning; flowX/flowY are in flow space for "paste here".
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    flowX: number;
    flowY: number;
    target: ContextMenuTarget;
    /** Node id of the right-clicked node, when target === "item". Used to
     *  decide whether to surface agent actions on a single device. */
    nodeId?: string;
  } | null>(null);

  // Last known cursor position in flow space. Updated whenever the mouse
  // moves over the canvas wrapper, so Ctrl+V can paste near the cursor.
  const lastCursorFlow = useRef<{ x: number; y: number } | null>(null);

  // Live cursor position in flow coordinates, used to render the rubber-band
  // preview while link mode waits for the second click.
  const [linkCursor, setLinkCursor] = useState<{ x: number; y: number } | null>(null);

  // Drag-to-draw state for rect/circle tools. Coordinates are in flow space.
  const [drawDrag, setDrawDrag] = useState<{
    kind: "rect" | "circle";
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);

  const selectedNodeIds = useMemo(
    () => new Set(selection.filter((s) => s.kind === "node").map((s) => s.id)),
    [selection],
  );
  const selectedEdgeIds = useMemo(
    () => new Set(selection.filter((s) => s.kind === "edge").map((s) => s.id)),
    [selection],
  );

  const rfNodes: Node[] = useMemo(() => {
    // Assign zIndex per shape based on its order in the topology's nodes array
    // so that "bring to front" / "send to back" works deterministically without
    // relying on DOM order. Shapes stay below devices (which use default 0).
    let shapeIdx = 0;
    // Nodes are only movable in select mode; other tools own the left-drag
    // gesture (panning, shape drawing, link creation).
    const draggable = toolMode === "select";
    const list: Node[] = nodes.map((n) => {
      if (n.shape) {
        const isText = n.shape.kind === "text";
        const z = -1000 + shapeIdx;
        shapeIdx += 1;
        return {
          id: n.id,
          type: isText ? "text" : `shape-${n.shape.kind}`,
          position: { x: n.x, y: n.y },
          data: { id: n.id, shape: n.shape } as ShapeNodeData & TextNodeData,
          selected: selectedNodeIds.has(n.id),
          zIndex: z,
          draggable,
        } as Node;
      }
      const readiness = deriveReadiness(n, backendWarnings);
      return {
        id: n.id,
        type: "device",
        position: { x: n.x, y: n.y },
        data: {
          name: n.name,
          kind: n.kind,
          status: readiness.status,
          reason: readiness.reasons[0] ?? "",
        } as DeviceNodeData,
        selected: selectedNodeIds.has(n.id),
        draggable,
      } as Node;
    });
    // Render a non-interactive preview while the user drag-draws a shape.
    if (drawDrag) {
      const x = Math.min(drawDrag.x1, drawDrag.x2);
      const y = Math.min(drawDrag.y1, drawDrag.y2);
      const width = Math.max(2, Math.abs(drawDrag.x2 - drawDrag.x1));
      const height = Math.max(2, Math.abs(drawDrag.y2 - drawDrag.y1));
      list.push({
        id: "__shape-preview",
        type: drawDrag.kind === "circle" ? "shape-circle" : "shape-rect",
        position: { x, y },
        data: {
          shape: {
            kind: drawDrag.kind,
            width,
            height,
            fill: "rgba(31,111,235,0.10)",
            stroke: "#1f6feb",
          },
        } as ShapeNodeData,
        selectable: false,
        draggable: false,
        zIndex: -1,
      } as Node);
    }
    return list;
  }, [nodes, selectedNodeIds, drawDrag, toolMode, backendWarnings]);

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
        selected: selectedEdgeIds.has(l.id),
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
  }, [links, nodes, selectedEdgeIds, showInterfaceLabels]);

  // React Flow is "controlled" by us — every position change during a drag
  // must be written back to the store, otherwise the node visually jumps to
  // wherever its last stored position says on the next render.
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const selectChanges = changes.filter((c) => c.type === "select");
      for (const c of changes) {
        if (c.type === "remove") {
          removeNode(c.id);
        } else if (c.type === "position" && c.position) {
          updateNode(c.id, { x: c.position.x, y: c.position.y });
        }
      }
      if (selectChanges.length > 0) {
        // Recompute selection from current store + this batch of changes.
        // React Flow emits one change per affected node when rubber-banding.
        const current = useTopology.getState().selection;
        const nodeSel = new Map<string, SelectionItem>();
        for (const s of current) {
          if (s.kind === "node") nodeSel.set(s.id, s);
        }
        for (const c of selectChanges) {
          if (c.type !== "select") continue;
          if (c.selected) nodeSel.set(c.id, { kind: "node", id: c.id });
          else nodeSel.delete(c.id);
        }
        const edges = current.filter((s) => s.kind === "edge");
        setSelection([...edges, ...nodeSel.values()]);
      }
    },
    [removeNode, setSelection, updateNode],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const selectChanges = changes.filter((c) => c.type === "select");
      for (const c of changes) {
        if (c.type === "remove") removeLink(c.id);
      }
      if (selectChanges.length > 0) {
        const current = useTopology.getState().selection;
        const edgeSel = new Map<string, SelectionItem>();
        for (const s of current) {
          if (s.kind === "edge") edgeSel.set(s.id, s);
        }
        for (const c of selectChanges) {
          if (c.type !== "select") continue;
          if (c.selected) edgeSel.set(c.id, { kind: "edge", id: c.id });
          else edgeSel.delete(c.id);
        }
        const nodeSel = current.filter((s) => s.kind === "node");
        setSelection([...nodeSel, ...edgeSel.values()]);
      }
    },
    [removeLink, setSelection],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      const state = useTopology.getState();
      const srcNode = state.nodes.find((n) => n.id === conn.source);
      const tgtNode = state.nodes.find((n) => n.id === conn.target);
      // Don't draw links from/to annotation shapes.
      if (srcNode?.shape || tgtNode?.shape) return;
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

  const onPaneClick = useCallback(
    (e: React.MouseEvent) => {
      // Text is click-to-place (it sizes to its content). Rect/circle are
      // handled by the drag-to-draw flow in onCanvasMouseDown, so don't
      // double-create here.
      if (toolMode === "text") {
        const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
        addShape("text", pos.x, pos.y);
        setToolMode("select");
        return;
      }
      if (toolMode === "rect" || toolMode === "circle") return;
      // In link mode, clicking empty pane cancels the pending source but
      // stays in link mode so the user can pick a new starting device.
      if (toolMode === "link") {
        if (linkSourceId) clearLinkSource();
        return;
      }
      clearSelection();
    },
    [toolMode, rf, addShape, setToolMode, clearSelection, linkSourceId, clearLinkSource],
  );

  const onNodeClick = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      if (toolMode !== "link") return;
      if (node.type !== "device") return;
      const state = useTopology.getState();
      const clicked = state.nodes.find((n) => n.id === node.id);
      if (!clicked || clicked.shape) return;

      if (!linkSourceId) {
        setLinkSource(node.id);
        return;
      }
      if (linkSourceId === node.id) {
        // Click the same node again to cancel selection.
        clearLinkSource();
        return;
      }
      const src = state.nodes.find((n) => n.id === linkSourceId);
      if (!src || src.shape) {
        clearLinkSource();
        return;
      }
      const usedOn = (nodeId: string) =>
        state.links.flatMap((l) => {
          const out: string[] = [];
          if (l.source === nodeId && l.source_interface) out.push(l.source_interface);
          if (l.target === nodeId && l.target_interface) out.push(l.target_interface);
          return out;
        });
      const srcVendor = src.netops?.vendor ?? "fake";
      const tgtVendor = clicked.netops?.vendor ?? "fake";
      addLink({
        id: genId(),
        source: linkSourceId,
        target: node.id,
        source_handle: "c",
        target_handle: "c",
        source_interface: nextInterfaceName(srcVendor, usedOn(linkSourceId)),
        target_interface: nextInterfaceName(tgtVendor, usedOn(node.id)),
      });
      // Stay in link mode for chaining; just clear the pending source.
      clearLinkSource();
    },
    [toolMode, linkSourceId, addLink, setLinkSource, clearLinkSource],
  );

  // Drag-to-draw: when rect/circle is active, mousedown on the empty canvas
  // starts a drag that previews the shape live and creates it on release.
  // Tiny drags (< 8px in either axis) fall back to the default centered size.
  const onCanvasMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      if (toolMode !== "rect" && toolMode !== "circle") return;
      const t = e.target as HTMLElement;
      // Only start from clicks on the React Flow pane background, not on
      // existing nodes/edges/controls.
      if (!t.classList?.contains("react-flow__pane")) return;
      const start = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setDrawDrag({ kind: toolMode, x1: start.x, y1: start.y, x2: start.x, y2: start.y });
      e.preventDefault();
    },
    [toolMode, rf],
  );

  useEffect(() => {
    if (!drawDrag) return;
    // Track the live drag in a ref so the mouseup handler reads the latest
    // values, and so the setState updater can stay pure (StrictMode would
    // otherwise double-invoke it and create duplicate shapes).
    const liveRef = { current: drawDrag };
    function onMove(ev: MouseEvent) {
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      liveRef.current = { ...liveRef.current, x2: p.x, y2: p.y };
      setDrawDrag(liveRef.current);
    }
    function onUp() {
      const prev = liveRef.current;
      // Clear state first so the effect tears down and won't fire onUp again.
      setDrawDrag(null);
      const w = Math.abs(prev.x2 - prev.x1);
      const h = Math.abs(prev.y2 - prev.y1);
      const x = Math.min(prev.x1, prev.x2);
      const y = Math.min(prev.y1, prev.y2);
      if (w < 8 || h < 8) {
        addShape(prev.kind, (prev.x1 + prev.x2) / 2, (prev.y1 + prev.y2) / 2);
      } else {
        addShape(prev.kind, x, y, { width: w, height: h, centered: false });
      }
      setToolMode("select");
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    // Intentionally depend only on whether a drag is in progress, not on the
    // live coordinates — listeners are attached once per drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawDrag !== null]);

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
      // After dropping a device, switch to select so the user can immediately
      // move/configure it without first reaching for the toolbar.
      setToolMode("select");
    },
    [rf, addNode, setToolMode],
  );

  // Right-click on a node opens the context menu. If the node isn't already
  // in the selection, replace selection with just it (standard editor UX).
  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: Node) => {
      e.preventDefault();
      const state = useTopology.getState();
      const inSel = state.selection.some(
        (s) => s.kind === "node" && s.id === node.id,
      );
      if (!inSel) state.setSelection([{ kind: "node", id: node.id }]);
      const flow = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        flowX: flow.x,
        flowY: flow.y,
        target: "item",
        nodeId: node.id,
      });
    },
    [rf],
  );

  const onPaneContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const flow = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        flowX: flow.x,
        flowY: flow.y,
        target: "pane",
      });
    },
    [rf],
  );

  const runContextAction = useCallback(
    (
      action: ContextMenuAction,
      at: { x: number; y: number } | null,
      ctxNodeId?: string,
    ) => {
      const state = useTopology.getState();
      const selectedIds = state.selection
        .filter((s) => s.kind === "node")
        .map((s) => s.id);
      if (typeof action === "object" && action.kind === "quick_action") {
        const id = ctxNodeId ?? selectedIds[0];
        const node = id ? state.nodes.find((n) => n.id === id) : null;
        if (node?.netops?.vendor) onQuickAction?.(node.name, action.actionId);
        return;
      }
      switch (action) {
        case "copy":
          copySelection();
          return;
        case "cut":
          cutSelection();
          return;
        case "paste":
          pasteClipboard(at);
          return;
        case "duplicate":
          duplicateSelection();
          return;
        case "delete":
          removeSelected();
          return;
        case "front":
        case "forward":
        case "backward":
        case "back": {
          if (selectedIds.length === 0) return;
          // Preserve relative stacking order: when sending forward/to-front,
          // iterate from lowest current index up so higher items stay above.
          // When sending backward/to-back, iterate from highest down so the
          // originally-lower item ends up on the bottom.
          const indexed = selectedIds.map((id) => ({
            id,
            idx: state.nodes.findIndex((n) => n.id === id),
          }));
          indexed.sort((a, b) =>
            action === "front" || action === "forward"
              ? a.idx - b.idx
              : b.idx - a.idx,
          );
          for (const { id } of indexed) reorderNode(id, action);
          return;
        }
      }
    },
    [copySelection, cutSelection, pasteClipboard, duplicateSelection, removeSelected, reorderNode, onQuickAction],
  );

  // Keyboard: Delete removes all selected nodes/edges. Escape cancels link
  // mode. Ctrl/Cmd+C/X/V/D mirror the context-menu actions.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.key === "Escape") {
        const s = useTopology.getState();
        if (s.toolMode === "link") {
          s.clearLinkSource();
          s.setToolMode("select");
          e.preventDefault();
        }
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        const key = e.key.toLowerCase();
        // Undo: Ctrl/Cmd+Z. Redo: Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y.
        if (key === "z") {
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
          return;
        }
        if (key === "y" && !e.shiftKey) {
          e.preventDefault();
          redo();
          return;
        }
        if (key === "a" && !e.shiftKey) {
          e.preventDefault();
          selectAll();
          return;
        }
        if (!e.shiftKey && (key === "c" || key === "x" || key === "d")) {
          if (useTopology.getState().selection.length === 0) return;
          e.preventDefault();
          if (key === "c") copySelection();
          else if (key === "x") cutSelection();
          else duplicateSelection();
          return;
        }
        if (key === "v" && !e.shiftKey) {
          if (!useTopology.getState().clipboard) return;
          e.preventDefault();
          pasteClipboard(lastCursorFlow.current);
          return;
        }
      }
      // Arrow-key nudge for the current node selection. Shift = 10px step.
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight")
      ) {
        const hasNodeSel = useTopology
          .getState()
          .selection.some((s) => s.kind === "node");
        if (!hasNodeSel) return;
        const step = e.shiftKey ? 10 : 1;
        let dx = 0;
        let dy = 0;
        if (e.key === "ArrowUp") dy = -step;
        else if (e.key === "ArrowDown") dy = step;
        else if (e.key === "ArrowLeft") dx = -step;
        else dx = step;
        e.preventDefault();
        nudgeSelection(dx, dy);
        return;
      }
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      if (useTopology.getState().selection.length === 0) return;
      e.preventDefault();
      removeSelected();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [removeSelected, copySelection, cutSelection, pasteClipboard, duplicateSelection, undo, redo, selectAll, nudgeSelection]);

  // Track the cursor in flow space whenever the mouse moves over the canvas,
  // so Ctrl+V can paste near where the user is looking.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    function onMove(ev: MouseEvent) {
      lastCursorFlow.current = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
    }
    function onLeave() {
      lastCursorFlow.current = null;
    }
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", onLeave);
    return () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
    };
  }, [rf]);

  // Track cursor in flow space while a link-source is pending, so the
  // rubber-band line follows the mouse. We attach to the wrapper rather
  // than the window to avoid running this work outside the canvas.
  useEffect(() => {
    if (toolMode !== "link" || !linkSourceId) {
      setLinkCursor(null);
      return;
    }
    function onMove(ev: MouseEvent) {
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      setLinkCursor({ x: p.x, y: p.y });
    }
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, [toolMode, linkSourceId, rf]);

  // Publish fitView so the command palette (mounted outside this provider)
  // can fit the viewport. Unregister on unmount.
  useEffect(() => {
    registerFitView(() => rf.fitView({ padding: 0.3 }));
    return () => registerFitView(null);
  }, [rf]);

  // Publish a focus action so chat entity references can bring what they
  // point at into view — moving the camera as little as possible (see
  // focusPlan.ts), since chips get clicked a lot.
  useEffect(() => {
    registerFocusNodes((ids) => {
      const el = wrapperRef.current;
      const box = unionBox(
        rf
          .getNodes()
          .filter((n) => ids.includes(n.id))
          .map((n) => ({
            x: n.positionAbsolute?.x ?? n.position.x,
            y: n.positionAbsolute?.y ?? n.position.y,
            width: n.width ?? 0,
            height: n.height ?? 0,
          })),
      );
      if (!el || !box) return 0;
      const viewport = rf.getViewport();
      const plan = planFocus(box, viewport, { width: el.clientWidth, height: el.clientHeight });
      if (plan.kind === "none") return 0;
      const duration = prefersReducedMotion() ? 0 : FOCUS_PAN_MS;
      if (plan.kind === "pan") rf.setCenter(plan.x, plan.y, { zoom: viewport.zoom, duration });
      else rf.fitView({ nodes: ids.map((id) => ({ id })), padding: 0.3, maxZoom: viewport.zoom, duration });
      return duration;
    });
    return () => registerFocusNodes(null);
  }, [rf]);

  // panOnDrag/selectionOnDrag depend on toolMode. In "pan" mode left-drag pans.
  // In other modes (incl. select / shape-placement), middle/right mouse still pans.
  const panOnDrag = toolMode === "pan" ? [0, 1, 2] : [1, 2];
  const selectionOnDrag = toolMode === "select";

  return (
    <div
      ref={wrapperRef}
      className={`canvas-host tool-${toolMode}`}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onMouseDown={onCanvasMouseDown}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionMode={ConnectionMode.Loose}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onNodeContextMenu={onNodeContextMenu}
        onPaneContextMenu={onPaneContextMenu}
        onNodeDragStart={beginHistoryEntry}
        onSelectionDragStart={beginHistoryEntry}
        deleteKeyCode={null}
        panOnDrag={panOnDrag}
        selectionOnDrag={selectionOnDrag}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode="Shift"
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
        {toolMode === "link" && linkSourceId && linkCursor && (
          <LinkPreview sourceId={linkSourceId} cursor={linkCursor} />
        )}
      </ReactFlow>
      {nodes.length === 0 && (
        <div className="canvas-empty-state">
          <h2>Start building your topology</h2>
          <ul>
            <li>Drag a device from the palette on the left onto the canvas.</li>
            <li>Or ask the agent on the right to generate a topology.</li>
            <li>New here? Try File → Open example topology (simulated devices).</li>
            <li>
              Press <span className="kbd">{MOD}+K</span> for commands,{" "}
              <span className="kbd">?</span> for shortcuts.
            </li>
          </ul>
        </div>
      )}
      {contextMenu && (() => {
        const ctxNode =
          contextMenu.nodeId
            ? nodes.find((n) => n.id === contextMenu.nodeId)
            : undefined;
        const vendor = ctxNode?.netops?.vendor;
        const quickActions = vendor ? quickActionsFor(vendor) : [];
        const quickActionsLabel =
          ctxNode && vendor && quickActions.length > 0 ? ctxNode.name : null;
        return (
          <CanvasContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            target={contextMenu.target}
            hasClipboard={hasClipboard}
            quickActions={quickActions.map((qa) => ({
              id: qa.id,
              label: qa.label,
              mode: qa.mode,
            }))}
            quickActionsLabel={quickActionsLabel}
            onAction={(action) =>
              runContextAction(
                action,
                { x: contextMenu.flowX, y: contextMenu.flowY },
                contextMenu.nodeId,
              )
            }
            onClose={() => setContextMenu(null)}
          />
        );
      })()}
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


/** Rubber-band line from the chosen source device's center to the cursor.
 *  Rendered inside the ReactFlow viewport so it inherits pan/zoom transform. */
function LinkPreview({
  sourceId,
  cursor,
}: {
  sourceId: string;
  cursor: { x: number; y: number };
}) {
  const transform = useStore((s: ReactFlowState) => s.transform);
  // Look up source node from React Flow's internal store so center stays
  // accurate during a drag (the topology store updates after the gesture).
  const srcNode = useStore((s: ReactFlowState) => s.nodeInternals.get(sourceId));
  if (!srcNode) return null;
  const w = srcNode.width ?? 56;
  const h = srcNode.height ?? 78;
  const cx = srcNode.position.x + w / 2;
  const cy = srcNode.position.y + h / 2;
  const [tx, ty, zoom] = transform;
  return (
    <svg
      className="link-preview-overlay"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        overflow: "visible",
      }}
    >
      <g transform={`translate(${tx} ${ty}) scale(${zoom})`}>
        <line
          x1={cx}
          y1={cy}
          x2={cursor.x}
          y2={cursor.y}
          stroke="#1f6feb"
          strokeWidth={2 / Math.max(zoom, 0.0001)}
          strokeDasharray={`${6 / Math.max(zoom, 0.0001)} ${4 / Math.max(zoom, 0.0001)}`}
        />
      </g>
    </svg>
  );
}

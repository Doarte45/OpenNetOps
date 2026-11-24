import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  ControlButton,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  getNodesBounds,
  useNodesStore,
  useReactFlow,
  useShallow,
  useViewportStore,
  type Connection,
  type EdgeChangeset,
  type NodeChangeset,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useGns3 } from "../gns3/gns3Store";
import {
  confirmGns3Removal,
  gns3InterfaceFor,
  nodeFromTemplate,
  reportGns3Issue,
} from "../gns3/gns3Sync";
import { Gns3TemplatePicker } from "../gns3/Gns3TemplatePicker";
import { Gns3SyncBar } from "../gns3/Gns3SyncBar";

/** Breathing room around the topology when fitting it to the viewport, as a
 *  React Flow 11 style factor: the fitted bounds are scaled by (1 + ratio). */
const FIT_PADDING_RATIO = 0.14;
/** The same padding in React Flow 13's terms. Bare numbers now mean pixels,
 *  so it's given as the per-side share of the viewport that reproduces the
 *  old zoom: zoom = w(1 - 2x) / bw = w / (bw(1 + r))  ⇒  x = r / (2(1 + r)). */
const FIT_PADDING = `${(FIT_PADDING_RATIO / (2 * (1 + FIT_PADDING_RATIO))) * 100}%` as const;
/** Don't blow a two-node topology up to giant icons. */
const FIT_MAX_ZOOM = 1.3;
// One object, so React Flow doesn't see new fit options on every render.
const FIT_VIEW_OPTIONS = { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM };
/** Small diagrams don't need a minimap even when partly off-screen. */
const MINIMAP_MIN_NODES = 16;
/** Below this, an automatic refit would make the diagram hard to read. */
const MIN_AUTO_ZOOM = 0.7;

/** Hides port labels that would collide with a device (icon or name) or with
 *  a label already placed. Labels on the selected device's links win. Runs
 *  after layout whenever the camera or the diagram changes. */
function LabelDeclutter({ host, nodes, edges }: { host: React.RefObject<HTMLDivElement | null>; nodes: unknown; edges: unknown }) {
  const transform = useViewportStore((s) => s.transform);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      const placed: DOMRect[] = [];
      el.querySelectorAll(".device-label, .device-symbol").forEach((n) => placed.push(n.getBoundingClientRect()));
      const labels = Array.from(el.querySelectorAll<HTMLElement>(".edge-iface"));
      for (const l of labels) l.classList.remove("collides");
      const priority = (l: HTMLElement) => (l.classList.contains("selected") || l.classList.contains("near") ? 1 : 0);
      labels.sort((a, b) => priority(b) - priority(a));
      for (const l of labels) {
        const r = l.getBoundingClientRect();
        if (r.width === 0) continue;
        const hit = placed.some(
          (p) => r.left < p.right - 1 && r.right > p.left + 1 && r.top < p.bottom - 1 && r.bottom > p.top + 1,
        );
        if (hit && priority(l) === 0) l.classList.add("collides");
        else placed.push(r);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [transform, nodes, edges, host]);
  return null;
}

/** Current zoom as a percentage; click to reset to 100%. */
function ZoomReadout({ onManual }: { onManual(): void }) {
  const zoom = useViewportStore((s) => s.transform[2]);
  const rf = useReactFlow();
  return (
    <ControlButton
      className="zoom-readout"
      onClick={() => {
        onManual();
        rf.zoomTo(1, { duration: prefersReducedMotion() ? 0 : 160 });
      }}
      title="Zoom level — click to reset to 100%"
      aria-label={`Zoom ${Math.round(zoom * 100)}%, reset to 100%`}
    >
      {Math.round(zoom * 100)}%
    </ControlButton>
  );
}

/** Publishes the zoom level as a CSS variable (--z) on the canvas host so
 *  labels can counter-scale and stay legible when zoomed out, and toggles
 *  `zoom-far` to drop port labels once they'd only be noise. Lives in its own
 *  component so zooming doesn't re-render the whole canvas. */
function ZoomVar({ host }: { host: React.RefObject<HTMLDivElement | null> }) {
  const zoom = useViewportStore((s) => s.transform[2]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    el.style.setProperty("--z", String(zoom));
    el.classList.toggle("zoom-far", zoom < 0.7);
  }, [zoom, host]);
  return null;
}
import { DEVICE_BOX, DeviceNode, type DeviceFlowNode } from "./DeviceNode";
import { DeviceEdge, type DeviceFlowEdge } from "./DeviceEdge";
import { LensControl } from "../stateCheck/LensControl";
import { ShapeNode, type ShapeFlowNode } from "./ShapeNode";
import { TextNode, type TextFlowNode } from "./TextNode";
import { applyDimensionChanges, pruneMeasured, type MeasuredSize } from "./measuredNodes";
import { reuseStable } from "./stableFlowItems";
import { PALETTE_DRAG_MIME } from "./NodePalette";
import { symbolByKind } from "./symbols";
import { nextInterfaceName } from "./interfaces";
import {
  genId,
  useTopology,
  type OnopsLink,
  type OnopsNode,
  type SelectionItem,
} from "./topologyStore";
import { CanvasContextMenu, type ContextMenuAction, type ContextMenuTarget } from "./CanvasContextMenu";
import { deriveReadiness } from "./readiness";
import { useCredentialRefs } from "./credentialRefsStore";
import { quickActionsFor } from "../agent/quickActions";
import { registerFitView, registerFocusNodes } from "./canvasBridge";
import { MOD } from "./shortcuts";
import { FOCUS_MARGIN, planFocus, unionBox } from "./focusPlan";
import { prefersReducedMotion } from "../motion";
import { IconPortLabels } from "../ui/icons";

/** Interface names for a new link. GNS3 nodes get their first free real
 *  port, and a node with none left refuses the link (returns null). */
function pickLinkInterfaces(
  src: OnopsNode,
  tgt: OnopsNode,
  links: OnopsLink[],
): { source?: string; target?: string } | null {
  const one = (n: OnopsNode): { name?: string; error?: string } => {
    const g = gns3InterfaceFor(n, links);
    if (g) return g;
    const used = links.flatMap((l) => {
      const out: string[] = [];
      if (l.source === n.id && l.source_interface) out.push(l.source_interface);
      if (l.target === n.id && l.target_interface) out.push(l.target_interface);
      return out;
    });
    return { name: nextInterfaceName(n.netops?.vendor ?? "fake", used) };
  };
  const a = one(src);
  const b = one(tgt);
  if (a.error || b.error) {
    reportGns3Issue(a.error ?? b.error!);
    return null;
  }
  return { source: a.name, target: b.name };
}

function uniqueNodeName(base: string, start: number): string {
  const taken = new Set(useTopology.getState().nodes.map((n) => n.name.toLowerCase()));
  let i = start;
  while (taken.has(`${base}${i}`.toLowerCase())) i += 1;
  return `${base}${i}`;
}

function selectedNodeIdsNow(): string[] {
  return useTopology
    .getState()
    .selection.filter((s) => s.kind === "node")
    .map((s) => s.id);
}

/** How long an entity-chip pan takes. */
const FOCUS_PAN_MS = 300;

const nodeTypes = {
  device: DeviceNode,
  "shape-rect": ShapeNode,
  "shape-circle": ShapeNode,
  text: TextNode,
};
const edgeTypes = { device: DeviceEdge };

type FlowNode = DeviceFlowNode | ShapeFlowNode | TextFlowNode;

interface CanvasProps {
  showInterfaceLabels: boolean;
  /** Fire-and-forget execution of a quick-action template against a single
   *  device. App.tsx provides the implementation (closes over agent + sidecar)
   *  and is responsible for pushing the synthetic transcript entries. */
  onQuickAction?: (deviceName: string, actionId: string) => void;
  /** Pixels on the right covered by a floating panel (the inspector); focus
   *  moves keep the selection out from under it. */
  rightInset?: number;
  /** Flip interface-label visibility (the toggle sits with the zoom controls). */
  onToggleInterfaceLabels?: () => void;
  /** Empty-state actions. */
  onOpenExample?: () => void;
  onOpen?: () => void;
  onOpenGns3?: () => void;
}

function CanvasInner({ showInterfaceLabels, onQuickAction, onOpenExample, onOpen, onOpenGns3, onToggleInterfaceLabels, rightInset = 0 }: CanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  // True while the camera should follow the canvas size (see the resize
  // observer below); cleared once the user pans or zooms.
  const autoFitRef = useRef(true);
  const insetRef = useRef(rightInset);
  insetRef.current = rightInset;
  const stopAutoFit = useCallback(() => {
    autoFitRef.current = false;
  }, []);
  const rf = useReactFlow();

  const nodes = useTopology((s) => s.nodes);
  const links = useTopology((s) => s.links);
  const selection = useTopology((s) => s.selection);
  const toolMode = useTopology((s) => s.toolMode);
  const backendWarnings = useTopology((s) => s.backendWarnings);
  const knownCredentialRefs = useCredentialRefs((s) => s.known);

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

  // Rendered node sizes from React Flow's `dimensions` changes. React Flow
  // reads sizes back from the nodes it's given (`measured`), and rfNodes is
  // rebuilt from the topology store, so they have to be carried across here.
  // A node handed over without them counts as unmeasured: it stays hidden and
  // fitView / bounds ignore it. See measuredNodes.ts.
  const [measured, setMeasured] = useState<Record<string, MeasuredSize>>({});
  // Whether nodes are being dragged (they have actually moved). React Flow
  // 13's getNodes() returns the nodes we pass in, which don't carry its
  // internal `dragging` flag. Set by the first dragging position change, which
  // also opens the drag's undo entry; cleared when the drag ends.
  const draggingRef = useRef(false);
  // The last nodes/edges handed to React Flow, so unchanged ones can be passed
  // again as the same objects (see stableFlowItems.ts). Without this, every
  // drag step re-renders every device and link on the canvas.
  const prevNodesRef = useRef<FlowNode[]>([]);
  const prevEdgesRef = useRef<DeviceFlowEdge[]>([]);

  const rfNodes: FlowNode[] = useMemo(() => {
    // Assign zIndex per shape based on its order in the topology's nodes array
    // so that "bring to front" / "send to back" works deterministically without
    // relying on DOM order. Shapes stay below devices (which use default 0).
    let shapeIdx = 0;
    // Nodes are only movable in select mode; other tools own the left-drag
    // gesture (panning, shape drawing, link creation).
    const draggable = toolMode === "select";
    const list: FlowNode[] = nodes.map((n): FlowNode => {
      if (n.shape) {
        const isText = n.shape.kind === "text";
        const z = -1000 + shapeIdx;
        shapeIdx += 1;
        return {
          id: n.id,
          type: isText ? "text" : `shape-${n.shape.kind}`,
          position: { x: n.x, y: n.y },
          measured: measured[n.id],
          data: { id: n.id, shape: n.shape },
          selected: selectedNodeIds.has(n.id),
          zIndex: z,
          draggable,
        } as ShapeFlowNode | TextFlowNode;
      }
      const readiness = deriveReadiness(n, backendWarnings, knownCredentialRefs);
      return {
        id: n.id,
        type: "device",
        position: { x: n.x, y: n.y },
        measured: measured[n.id],
        data: {
          name: n.name,
          kind: n.kind,
          status: readiness.status,
          reason: readiness.reasons[0] ?? "",
        },
        selected: selectedNodeIds.has(n.id),
        draggable,
      };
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
        measured: measured["__shape-preview"],
        data: {
          shape: {
            kind: drawDrag.kind,
            width,
            height,
            fill: "rgba(31,111,235,0.10)",
            stroke: "#1f6feb",
          },
        },
        selectable: false,
        draggable: false,
        zIndex: -1,
      });
    }
    prevNodesRef.current = reuseStable(prevNodesRef.current, list);
    return prevNodesRef.current;
  }, [nodes, selectedNodeIds, drawDrag, toolMode, backendWarnings, knownCredentialRefs, measured]);

  // Forget sizes of nodes that left the canvas, so a reused id (another file,
  // the next shape preview) doesn't start out with a stale size.
  useEffect(() => {
    setMeasured((prev) => pruneMeasured(prev, rfNodes.map((n) => n.id)));
  }, [rfNodes]);

  // A drag can end without onNodeDragStop: switching tools mid-drag makes the
  // nodes undraggable, which drops the drag silently.
  useEffect(() => {
    if (toolMode !== "select") draggingRef.current = false;
  }, [toolMode]);

  const rfEdges: DeviceFlowEdge[] = useMemo(() => {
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

    const list = links.map((l): DeviceFlowEdge => {
      const sk = handleKey(l.source, l.source_handle);
      const tk = handleKey(l.target, l.target_handle);
      const sGroup = sourceGroups.get(sk) ?? [];
      const tGroup = targetGroups.get(tk) ?? [];
      return {
        id: l.id,
        type: "device",
        source: l.source,
        target: l.target,
        // Every device has a single centre handle. Stored links may still name
        // the old side handles ("t", "b", ...): React Flow 11 fell back to a
        // node's only handle when the id didn't match, but 12+ drops the edge,
        // so let it pick the node's first (only) handle instead.
        sourceHandle: undefined,
        targetHandle: undefined,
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
          sourceSelected: selectedNodeIds.has(l.source),
          targetSelected: selectedNodeIds.has(l.target),
        },
      };
    });
    prevEdgesRef.current = reuseStable(prevEdgesRef.current, list);
    return prevEdgesRef.current;
  }, [links, nodes, selectedEdgeIds, selectedNodeIds, showInterfaceLabels]);

  // React Flow is "controlled" by us — every position change during a drag
  // must be written back to the store, otherwise the node visually jumps to
  // wherever its last stored position says on the next render.
  const onNodesChange = useCallback(
    (changes: NodeChangeset<FlowNode>) => {
      setMeasured((prev) => applyDimensionChanges(prev, changes));
      const selectChanges = changes.getByType("select");
      for (const c of changes) {
        if (c.type === "remove") {
          removeNode(c.id);
        } else if (c.type === "position" && c.position) {
          if (c.dragging && !draggingRef.current) {
            draggingRef.current = true;
            beginHistoryEntry();
          } else if (c.dragging === false) {
            // End of drag. Also emitted when React Flow aborts one (the
            // dragged node is removed mid-drag), which skips onNodeDragStop.
            draggingRef.current = false;
          }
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
          if (c.selected) nodeSel.set(c.id, { kind: "node", id: c.id });
          else nodeSel.delete(c.id);
        }
        const edges = current.filter((s) => s.kind === "edge");
        setSelection([...edges, ...nodeSel.values()]);
      }
    },
    [removeNode, setSelection, updateNode, beginHistoryEntry],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChangeset<DeviceFlowEdge>) => {
      const selectChanges = changes.getByType("select");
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
      if (!srcNode || !tgtNode) return;
      const ifaces = pickLinkInterfaces(srcNode, tgtNode, state.links);
      if (!ifaces) return;
      addLink({
        id: genId(),
        source: conn.source,
        target: conn.target,
        source_handle: conn.sourceHandle ?? undefined,
        target_handle: conn.targetHandle ?? undefined,
        source_interface: ifaces.source,
        target_interface: ifaces.target,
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
    (_e: React.MouseEvent, node: FlowNode) => {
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
      const ifaces = pickLinkInterfaces(src, clicked, state.links);
      if (!ifaces) {
        clearLinkSource();
        return;
      }
      addLink({
        id: genId(),
        source: linkSourceId,
        target: node.id,
        source_handle: "c",
        target_handle: "c",
        source_interface: ifaces.source,
        target_interface: ifaces.target,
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
      if (useTopology.getState().gns3Link) {
        if (useGns3.getState().live) {
          // Ask which GNS3 template to create it from, right where it landed.
          setTemplateDrop({
            kind,
            label: sym.label,
            screenX: e.clientX,
            screenY: e.clientY,
            node: {
              id,
              name: uniqueNodeName(baseName, existingCount + 1),
              kind,
              x: position.x - DEVICE_BOX / 2,
              y: position.y - DEVICE_BOX / 2,
            },
          });
          return;
        }
        reportGns3Issue(
          "Not connected to the GNS3 server, so the new device is on the canvas only. " +
            "Connect, then use “Create in GNS3” in its inspector.",
        );
      }
      addNode({
        id,
        name: `${baseName}${existingCount + 1}`,
        kind,
        node_type: sym.nodeType,
        x: position.x - DEVICE_BOX / 2,
        y: position.y - DEVICE_BOX / 2,
        netops: { vendor: sym.defaultVendor, mgmt_ip: "" },
      });
      // After dropping a device, switch to select so the user can immediately
      // move/configure it without first reaching for the toolbar.
      setToolMode("select");
    },
    [rf, addNode, setToolMode],
  );
  const [templateDrop, setTemplateDrop] = useState<{
    kind: string;
    label: string;
    screenX: number;
    screenY: number;
    node: { id: string; name: string; kind: string; x: number; y: number };
  } | null>(null);

  // Right-click on a node opens the context menu. If the node isn't already
  // in the selection, replace selection with just it (standard editor UX).
  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: FlowNode) => {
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
    (e: React.MouseEvent | MouseEvent) => {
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
          if (!confirmGns3Removal(selectedIds)) return;
          cutSelection();
          return;
        case "paste":
          pasteClipboard(at);
          return;
        case "duplicate":
          duplicateSelection();
          return;
        case "delete":
          if (!confirmGns3Removal(selectedIds)) return;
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
        } else if (
          s.selection.length > 0 &&
          !document.querySelector(".canvas-context-menu, [role='menu'], [role='dialog']")
        ) {
          // Esc dismisses the floating inspector.
          s.clearSelection();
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
          else if (key === "x") {
            if (confirmGns3Removal(selectedNodeIdsNow())) cutSelection();
          }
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
      if (!confirmGns3Removal(selectedNodeIdsNow())) return;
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
    registerFitView(() => {
      autoFitRef.current = true;
      rf.fitView({ padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, duration: prefersReducedMotion() ? 0 : 200 });
    });
    return () => registerFitView(null);
  }, [rf]);

  // Fit the topology when one is opened (or first appears on an empty
  // canvas), so it fills the view instead of sitting at the default zoom.
  const loadSeq = useTopology((s) => s.loadSeq);
  const hadNodes = useRef(false);
  const lastSeq = useRef<number | undefined>(undefined);
  useEffect(() => {
    const has = nodes.length > 0;
    // A newly opened document — saving (which only sets the path) doesn't count.
    const opened = lastSeq.current !== undefined && lastSeq.current !== loadSeq;
    if (has && (!hadNodes.current || opened)) {
      // Two frames: React Flow measures node sizes after the first paint.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          autoFitRef.current = true;
          rf.fitView({ padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM });
        }),
      );
    }
    hadNodes.current = has;
    lastSeq.current = loadSeq;
  }, [nodes.length, loadSeq, rf]);

  // The camera follows the canvas size (panels opening and closing) until
  // the user pans or zooms by hand. A refit is skipped when it would shrink
  // the topology past legibility; the selection is kept in view instead.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    let prev = { w: el.clientWidth, h: el.clientHeight };
    const ro = new ResizeObserver(() => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      const before = prev;
      prev = next;
      if (Math.abs(next.w - before.w) < 2 && Math.abs(next.h - before.h) < 2) return;
      if (!autoFitRef.current) return;
      const all = rf.getNodes();
      if (all.length === 0 || next.w === 0) return;
      const r = rf.getNodesBounds(all);
      const pad = 1 + 2 * FIT_PADDING_RATIO;
      const zoomFit = Math.min(next.w / (r.width * pad), next.h / (r.height * pad), FIT_MAX_ZOOM);
      if (zoomFit >= MIN_AUTO_ZOOM) rf.fitView({ padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rf]);

  // The minimap only earns its space when part of the topology is off-screen.
  const bounds = useNodesStore(
    useShallow((s) => {
      const all = Array.from(s.nodeLookup.values());
      if (all.length === 0) return null;
      const { x, y, width, height } = getNodesBounds(all, { nodeLookup: s.nodeLookup });
      return { x, y, width, height };
    }),
  );
  const contentFits = useViewportStore((s) => {
    const r = bounds;
    if (!r || !s.width || !s.height) return true;
    const [tx, ty, z] = s.transform;
    return (
      r.x * z + tx >= -4 &&
      r.y * z + ty >= -4 &&
      (r.x + r.width) * z + tx <= s.width + 4 &&
      (r.y + r.height) * z + ty <= s.height + 4
    );
  });

  // Publish a focus action so chat entity references can bring what they
  // point at into view — moving the camera as little as possible (see
  // focusPlan.ts), since chips get clicked a lot.
  useEffect(() => {
    registerFocusNodes((ids, opts) => {
      const el = wrapperRef.current;
      const box = unionBox(
        ids
          .map((id) => rf.getInternalNode(id))
          .filter((n) => n !== undefined)
          .map((n) => ({
            x: n.internals.positionAbsolute.x,
            y: n.internals.positionAbsolute.y,
            width: n.measured.width ?? 0,
            height: n.measured.height ?? 0,
          })),
      );
      if (!el || !box) return 0;
      const viewport = rf.getViewport();
      if (opts?.panOnly) {
        // Don't yank the canvas out from under a drag or an open context menu.
        if (draggingRef.current || document.querySelector(".canvas-context-menu")) return 0;
        const w = el.clientWidth - insetRef.current;
        const z = viewport.zoom;
        // Nothing sensible to do if the selection can't fit beside the inspector.
        if (w < 160 || box.width * z > w - 2 * FOCUS_MARGIN) return 0;
        const right = (box.x + box.width) * z + viewport.x;
        if (right <= w - FOCUS_MARGIN) return 0;
        const duration = prefersReducedMotion() ? 0 : FOCUS_PAN_MS;
        rf.setViewport({ x: viewport.x + (w - FOCUS_MARGIN - right), y: viewport.y, zoom: z }, { duration });
        return duration;
      }
      const plan = planFocus(box, viewport, {
        width: Math.max(120, el.clientWidth - insetRef.current),
        height: el.clientHeight,
      });
      if (plan.kind === "none") return 0;
      const duration = prefersReducedMotion() ? 0 : FOCUS_PAN_MS;
      // Centre within the uncovered region (left of a floating inspector),
      // not the whole canvas.
      const inset = insetRef.current;
      if (plan.kind === "pan") {
        // Move only as far as needed to bring the target inside the margins.
        const w = Math.max(120, el.clientWidth - inset);
        const h = el.clientHeight;
        const z = viewport.zoom;
        const left = box.x * z + viewport.x;
        const top = box.y * z + viewport.y;
        const right = left + box.width * z;
        const bottom = top + box.height * z;
        const dx = left < FOCUS_MARGIN ? FOCUS_MARGIN - left : right > w - FOCUS_MARGIN ? w - FOCUS_MARGIN - right : 0;
        const dy = top < FOCUS_MARGIN ? FOCUS_MARGIN - top : bottom > h - FOCUS_MARGIN ? h - FOCUS_MARGIN - bottom : 0;
        rf.setViewport({ x: viewport.x + dx, y: viewport.y + dy, zoom: z }, { duration });
      } else {
        const w = Math.max(120, el.clientWidth - inset);
        const h = el.clientHeight;
        const zoom = Math.min(
          viewport.zoom,
          (w - 2 * FOCUS_MARGIN) / Math.max(1, box.width),
          (h - 2 * FOCUS_MARGIN) / Math.max(1, box.height),
        );
        rf.setViewport(
          { x: (w - box.width * zoom) / 2 - box.x * zoom, y: (h - box.height * zoom) / 2 - box.y * zoom, zoom },
          { duration },
        );
      }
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
      <Gns3SyncBar />
      {templateDrop && (
        <Gns3TemplatePicker
          kind={templateDrop.kind}
          kindLabel={templateDrop.label}
          x={templateDrop.screenX}
          y={templateDrop.screenY}
          onCancel={() => setTemplateDrop(null)}
          onPick={(t) => {
            const drop = templateDrop;
            setTemplateDrop(null);
            addNode(nodeFromTemplate(t, drop.node));
            setToolMode("select");
          }}
        />
      )}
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
        onMoveStart={(e) => {
          // Only user gestures carry an event; our own fits don't.
          if (e) autoFitRef.current = false;
        }}
        onNodeContextMenu={onNodeContextMenu}
        onPaneContextMenu={onPaneContextMenu}
        // The drag's undo entry opens on the first actual move (in
        // onNodesChange), so a plain click doesn't add an empty one. Keep
        // React Flow 13's default 1px drag threshold: at 0 it selects on
        // mousedown instead of click, and Shift+click (multi-select) breaks.
        // Fires for node and selection-box drags alike since React Flow 12.
        onNodeDragStop={() => {
          draggingRef.current = false;
        }}
        deleteKeyCode={null}
        // In link mode a click only picks a link end: selecting would open
        // the inspector over the canvas (and pan the view to make room),
        // hiding or moving the device you're about to click next.
        elementsSelectable={toolMode !== "link"}
        panOnDrag={panOnDrag}
        selectionOnDrag={selectionOnDrag}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode="Shift"
        // React Flow 11 never raised edges on selection; 13 does by default.
        elevateEdgesOnSelect={false}
        // React Flow 13 follows the OS light/dark preference unless told
        // otherwise. The canvas look is styled for 11's (light) defaults.
        forceColorMode="light"
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        proOptions={{ hideAttribution: true }}
      >
        <ZoomVar host={wrapperRef} />
        <LabelDeclutter host={wrapperRef} nodes={rfNodes} edges={rfEdges} />
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--canvas-dot)" />
        {nodes.length > 0 && (
          <Controls
            showInteractive={false}
            position="bottom-left"
            fitViewOptions={FIT_VIEW_OPTIONS}
            onZoomIn={stopAutoFit}
            onZoomOut={stopAutoFit}
            onFitView={() => {
              autoFitRef.current = true;
            }}
          >
            <ZoomReadout onManual={stopAutoFit} />
            {onToggleInterfaceLabels && (
              <ControlButton
                className={`labels-toggle${showInterfaceLabels ? " on" : ""}`}
                onClick={onToggleInterfaceLabels}
                title={`${showInterfaceLabels ? "Hide" : "Show"} interface names on links`}
                aria-label="Interface labels"
                aria-pressed={showInterfaceLabels}
              >
                <IconPortLabels size={15} />
              </ControlButton>
            )}
          </Controls>
        )}
        {nodes.length >= MINIMAP_MIN_NODES && !contentFits && (
          <MiniMap
            position="bottom-left"
            pannable
            zoomable
            onPointerDownCapture={stopAutoFit}
            onWheelCapture={stopAutoFit}
            nodeColor={(n) => (n.selected ? "var(--accent)" : "var(--minimap-node)")}
            nodeBorderRadius={3}
            nodeStrokeWidth={0}
            maskColor="var(--minimap-mask)"
            style={{ width: 150, height: 96 }}
          />
        )}
        {toolMode === "link" && linkSourceId && linkCursor && (
          <LinkPreview sourceId={linkSourceId} cursor={linkCursor} />
        )}
      </ReactFlow>
      {nodes.length > 0 && <LensControl />}
      {nodes.length === 0 && (
        <div className="canvas-empty-state">
          <div className="empty-card">
            <div className="empty-illustration" aria-hidden="true">
              <svg width="88" height="56" viewBox="0 0 88 56">
                <g stroke="var(--border-2)" strokeWidth="1.5" strokeDasharray="3 3">
                  <line x1="44" y1="16" x2="16" y2="42" />
                  <line x1="44" y1="16" x2="72" y2="42" />
                  <line x1="16" y1="42" x2="72" y2="42" />
                </g>
                <circle cx="44" cy="14" r="9" fill="var(--accent-weak)" stroke="var(--accent)" strokeWidth="1.5" />
                <circle cx="16" cy="42" r="7" fill="var(--surface-2)" stroke="var(--border-2)" strokeWidth="1.5" />
                <circle cx="72" cy="42" r="7" fill="var(--surface-2)" stroke="var(--border-2)" strokeWidth="1.5" />
              </svg>
            </div>
            <h2>Start building your topology</h2>
            <p>
              Drag devices in from the <strong>Devices</strong> panel, or ask the
              agent to generate a network for you.
            </p>
            <div className="empty-actions">
              {onOpenExample && (
                <button className="btn primary" onClick={onOpenExample}>
                  Open example topology
                </button>
              )}
              {onOpen && (
                <button className="btn" onClick={onOpen}>
                  Open file…
                </button>
              )}
              {onOpenGns3 && (
                <button className="btn" onClick={onOpenGns3}>
                  Open from GNS3…
                </button>
              )}
            </div>
            <div className="empty-foot">
              <span className="kbd">{MOD}+K</span> commands
              <span className="dot-sep" />
              <span className="kbd">?</span> shortcuts
            </div>
          </div>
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
  const transform = useViewportStore((s) => s.transform);
  // Look up source node from React Flow's internal store so center stays
  // accurate during a drag (the topology store updates after the gesture).
  const srcNode = useNodesStore((s) => s.nodeLookup.get(sourceId));
  if (!srcNode) return null;
  const pos = srcNode.internals.positionAbsolute;
  const w = srcNode.measured.width ?? DEVICE_BOX;
  const cx = pos.x + w / 2;
  // Devices anchor links at their icon's centre, not the node's.
  const cy = pos.y + (srcNode.type === "device" ? DEVICE_BOX / 2 : (srcNode.measured.height ?? DEVICE_BOX) / 2);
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
          stroke="var(--accent)"
          strokeWidth={2 / Math.max(zoom, 0.0001)}
          strokeDasharray={`${6 / Math.max(zoom, 0.0001)} ${4 / Math.max(zoom, 0.0001)}`}
        />
      </g>
    </svg>
  );
}

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { DEVICE_BOX, symbolByKind } from "./symbols";
import { useTopology } from "./topologyStore";
import { statusClass, statusLabel, type ReadinessStatus } from "./readiness";
import { useRuntimeStatus } from "../agent/runtimeStatusStore";
import { useThreadActivity } from "../agent/threads";
import { useCanvasHighlight } from "./canvasHighlight";
import { useGns3 } from "../gns3/gns3Store";
import { NodeSimPathBadge } from "./simPathLens";
import { NodeLensDecor, NodeLensTag } from "../stateCheck/canvasLens";
import { DeviceIcon } from "./DeviceIcon";

export type DeviceNodeData = {
  name: string;
  kind: string;
  status: ReadinessStatus;
  /** First reason from the readiness derivation — shown as the node tooltip. */
  reason: string;
};

export type DeviceFlowNode = Node<DeviceNodeData, "device">;

export { DEVICE_BOX };

function DeviceNodeImpl({ id, data, selected }: NodeProps<DeviceFlowNode>) {
  const sym = symbolByKind(data.kind);
  const size = sym?.size ?? 56;
  const isLinkSource = useTopology((s) => s.linkSourceId === id);
  const isUnconfigured = data.status === "unconfigured";
  const runtimeStatus = useRuntimeStatus((s) => s.byName[data.name]);
  // How the open thread used this device (show commands vs config).
  const threadTouch = useThreadActivity((s) => s.devices[data.name]);
  // Emphasis from a chat entity chip: hover highlight, and a pulse on click
  // (keyed by nonce so a repeat click restarts it).
  const hovered = useCanvasHighlight((s) => s.hovered.includes(id));
  const pulseNonce = useCanvasHighlight((s) => (s.pulse?.ids.includes(id) ? s.pulse.nonce : 0));
  // Live GNS3 run state, only while connected to the node's server: a node
  // that isn't running is dimmed so it's obvious commands can't reach it.
  const gns3NodeId = useTopology((s) => s.nodes.find((n) => n.id === id)?.gns3?.node_id);
  const gns3Status = useGns3((s) =>
    gns3NodeId && s.live ? s.status[gns3NodeId] ?? null : null,
  );
  const gns3Down = gns3Status === "stopped" || gns3Status === "suspended";
  // On a GNS3-linked canvas: a device that doesn't exist in the project
  // (yet) — being created, or canvas-only.
  const gns3Absent = useTopology((s) => {
    if (!s.gns3Link) return null;
    const n = s.nodes.find((x) => x.id === id);
    if (!n || n.shape || n.gns3?.node_id) return null;
    return n.gns3 ? "pending" : "canvas-only";
  });
  return (
    <div
      className={[
        "device-node",
        selected ? "selected" : "",
        isUnconfigured ? "unconfigured" : "",
        isLinkSource ? "linking-source" : "",
        runtimeStatus ? `agent-${runtimeStatus}` : "",
        threadTouch ? `thread-${threadTouch}` : "",
        gns3Down ? "gns3-down" : "",
        gns3Absent ? "gns3-absent" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: DEVICE_BOX, height: DEVICE_BOX + 24 }}
      title={[
        data.reason,
        gns3Down ? `GNS3: ${gns3Status} — start it to run commands` : "",
        gns3Absent === "pending" ? "Not created in GNS3 yet" : "",
        gns3Absent === "canvas-only" ? "Canvas only — not in the GNS3 project" : "",
        threadTouch
          ? threadTouch === "config"
            ? "This thread ran config here"
            : "This thread inspected this device"
          : "",
      ]
        .filter(Boolean)
        .join("\n")}
    >
      {/* Single hidden handle anchored at the icon center. Edges always
          render from device-center to device-center. The handle isn't
          interactive — links are created via the toolbar's Link tool. */}
      <Handle
        type="source"
        position={Position.Top}
        id="c"
        style={{
          top: DEVICE_BOX / 2,
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: 1,
          height: 1,
          minWidth: 0,
          minHeight: 0,
          opacity: 0,
          pointerEvents: "none",
          border: 0,
          background: "transparent",
        }}
      />

      <div className="device-box" style={{ width: DEVICE_BOX, height: DEVICE_BOX }}>
      <div className="device-symbol" style={{ width: size, height: size }}>
        {sym ? (
          <DeviceIcon sym={sym} alt={sym.label} />
        ) : (
          <div className="device-fallback">?</div>
        )}
        {(hovered || pulseNonce > 0) && (
          <span
            key={pulseNonce}
            className={`focus-ring${hovered ? " hovered" : ""}${pulseNonce ? " pulse" : ""}`}
            aria-hidden="true"
          />
        )}
        {gns3Down && (
          <span className={`gns3-run-badge ${gns3Status}`} aria-label={`GNS3 ${gns3Status}`} />
        )}
        <NodeLensDecor id={id} />
        {data.status !== "ready" && data.status !== "simulated" && data.status !== "diagram_only" && (
          <span
            className={`readiness-dot ${statusClass(data.status)}`}
            aria-label={statusLabel(data.status)}
          />
        )}
      </div>
      </div>
      <div className="device-label">{data.name}</div>
      <NodeLensTag id={id} />
      <NodeSimPathBadge id={id} />
    </div>
  );
}

export const DeviceNode = memo(DeviceNodeImpl);

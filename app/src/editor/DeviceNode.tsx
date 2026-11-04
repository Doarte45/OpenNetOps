import { memo } from "react";
import { Handle, Position, type NodeProps } from "reactflow";
import { symbolByKind } from "./symbols";
import { useTopology } from "./topologyStore";
import { statusClass, statusLabel, type ReadinessStatus } from "./readiness";
import { useRuntimeStatus } from "../agent/runtimeStatusStore";
import { useThreadActivity } from "../agent/threads";
import { useCanvasHighlight } from "./canvasHighlight";

export interface DeviceNodeData {
  name: string;
  kind: string;
  status: ReadinessStatus;
  /** First reason from the readiness derivation — shown as the node tooltip. */
  reason: string;
}

/** Every device occupies the same square, whatever its tile size, so names
 *  share a baseline and links meet the icon's centre. */
export const DEVICE_BOX = 64;

function DeviceNodeImpl({ id, data, selected }: NodeProps<DeviceNodeData>) {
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
  return (
    <div
      className={[
        "device-node",
        selected ? "selected" : "",
        isUnconfigured ? "unconfigured" : "",
        isLinkSource ? "linking-source" : "",
        runtimeStatus ? `agent-${runtimeStatus}` : "",
        threadTouch ? `thread-${threadTouch}` : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: DEVICE_BOX, height: DEVICE_BOX + 24 }}
      title={
        threadTouch
          ? `${data.reason}
${threadTouch === "config" ? "This thread ran config here" : "This thread inspected this device"}`
          : data.reason
      }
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
          <img src={sym.symbol} alt={sym.label} draggable={false} />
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
        {data.status !== "ready" && data.status !== "fake" && (
          <span
            className={`readiness-dot ${statusClass(data.status)}`}
            aria-label={statusLabel(data.status)}
          />
        )}
      </div>
      </div>
      <div className="device-label">{data.name}</div>
    </div>
  );
}

export const DeviceNode = memo(DeviceNodeImpl);

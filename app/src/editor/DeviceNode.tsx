import { memo } from "react";
import { Handle, Position, type NodeProps } from "reactflow";
import { symbolByKind } from "./symbols";

export interface DeviceNodeData {
  name: string;
  kind: string;
  configured: boolean; // has netops vendor + (mgmt_ip OR vendor=fake)
}

function DeviceNodeImpl({ data, selected }: NodeProps<DeviceNodeData>) {
  const sym = symbolByKind(data.kind);
  const size = sym?.size ?? 56;
  return (
    <div
      className={`device-node ${selected ? "selected" : ""} ${data.configured ? "" : "unconfigured"}`}
      style={{ width: size, height: size + 22 }}
      title={data.configured ? "" : "Click to set vendor and management IP"}
    >
      {/* Handles on all four sides. With ReactFlow connectionMode="loose"
          each handle can act as both source and target, so the user can
          drag from any side of one node to any side of another. */}
      <Handle type="source" position={Position.Top}    id="t" />
      <Handle type="source" position={Position.Bottom} id="b" />
      <Handle type="source" position={Position.Right}  id="r" />
      <Handle type="source" position={Position.Left}   id="l" />

      <div className="device-symbol" style={{ width: size, height: size }}>
        {sym ? (
          <img src={sym.symbol} alt={sym.label} draggable={false} />
        ) : (
          <div className="device-fallback">?</div>
        )}
      </div>
      <div className="device-label">{data.name}</div>
    </div>
  );
}

export const DeviceNode = memo(DeviceNodeImpl);

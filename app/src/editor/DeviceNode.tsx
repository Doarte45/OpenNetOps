import { memo } from "react";
import { Handle, Position, type NodeProps } from "reactflow";
import { symbolByKind } from "./symbols";
import { useTopology } from "./topologyStore";

export interface DeviceNodeData {
  name: string;
  kind: string;
  configured: boolean; // has netops vendor + (mgmt_ip OR vendor=fake)
}

function DeviceNodeImpl({ id, data, selected }: NodeProps<DeviceNodeData>) {
  const sym = symbolByKind(data.kind);
  const size = sym?.size ?? 56;
  const isLinkSource = useTopology((s) => s.linkSourceId === id);
  return (
    <div
      className={[
        "device-node",
        selected ? "selected" : "",
        data.configured ? "" : "unconfigured",
        isLinkSource ? "linking-source" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: size, height: size + 22 }}
      title={data.configured ? "" : "Click to set vendor and management IP"}
    >
      {/* Single hidden handle anchored at the icon center. Edges always
          render from device-center to device-center. The handle isn't
          interactive — links are created via the toolbar's Link tool. */}
      <Handle
        type="source"
        position={Position.Top}
        id="c"
        style={{
          top: "50%",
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

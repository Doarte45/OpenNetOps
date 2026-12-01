import { memo } from "react";
import { NodeResizer, type Node, type NodeProps } from "@xyflow/react";
import { useTopology, type OnopsShape } from "./topologyStore";
import { themedTextColor } from "./colors";

export type ShapeNodeData = {
  shape: OnopsShape;
};

export type ShapeFlowNode = Node<ShapeNodeData, "shape-rect" | "shape-circle">;

function ShapeNodeImpl({ id, data, selected }: NodeProps<ShapeFlowNode>) {
  const updateShape = useTopology((s) => s.updateShape);
  const updateNode = useTopology((s) => s.updateNode);

  const { shape } = data;
  const isCircle = shape.kind === "circle";
  const fillOpacity = shape.fillOpacity ?? 0.12;
  const strokeOpacity = shape.strokeOpacity ?? 1;
  const strokeWidth = shape.strokeWidth ?? 1.5;

  // The preview node uses a synthetic id and doesn't need resize handles.
  const showResize = selected && id !== "__shape-preview";

  return (
    <div
      className={`shape-node ${selected ? "selected" : ""}`}
      style={{ width: shape.width, height: shape.height }}
    >
      <NodeResizer
        isVisible={showResize}
        minWidth={20}
        minHeight={20}
        keepAspectRatio={isCircle && false /* let user free-form ellipses */}
        onResize={(_e, params) => {
          updateShape(id, { width: params.width, height: params.height });
          updateNode(id, { x: params.x, y: params.y });
        }}
      />
      <svg
        width={shape.width}
        height={shape.height}
        style={{ display: "block", overflow: "visible" }}
      >
        {isCircle ? (
          <ellipse
            cx={shape.width / 2}
            cy={shape.height / 2}
            rx={Math.max(1, shape.width / 2 - 1)}
            ry={Math.max(1, shape.height / 2 - 1)}
            fill={shape.fill ?? "#1f6feb"}
            fillOpacity={fillOpacity}
            stroke={shape.stroke ?? "#1f6feb"}
            strokeOpacity={strokeOpacity}
            strokeWidth={strokeWidth}
          />
        ) : (
          <rect
            x={1}
            y={1}
            width={Math.max(1, shape.width - 2)}
            height={Math.max(1, shape.height - 2)}
            rx={6}
            ry={6}
            fill={shape.fill ?? "#1f6feb"}
            fillOpacity={fillOpacity}
            stroke={shape.stroke ?? "#1f6feb"}
            strokeOpacity={strokeOpacity}
            strokeWidth={strokeWidth}
          />
        )}
      </svg>
      {shape.text && (
        <div
          className="shape-label"
          style={{
            color: themedTextColor(shape.color),
            fontSize: shape.fontSize ?? 12,
          }}
        >
          {shape.text}
        </div>
      )}
    </div>
  );
}

export const ShapeNode = memo(ShapeNodeImpl);

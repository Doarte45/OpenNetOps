import { memo, useEffect, useRef, useState } from "react";
import { NodeResizer, type Node, type NodeProps } from "@xyflow/react";
import { useTopology, type OnopsShape } from "./topologyStore";
import { themedTextColor } from "./colors";

export type TextNodeData = {
  id: string;
  shape: OnopsShape;
};

export type TextFlowNode = Node<TextNodeData, "text">;

function TextNodeImpl({ id, data, selected }: NodeProps<TextFlowNode>) {
  const updateShape = useTopology((s) => s.updateShape);
  const updateShapeBounds = useTopology((s) => s.updateShapeBounds);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.shape.text ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(data.shape.text ?? "");
  }, [data.shape.text]);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  function commit() {
    setEditing(false);
    if (draft !== (data.shape.text ?? "")) {
      updateShape(id, { text: draft });
    }
  }

  return (
    <div
      className={`text-node ${selected ? "selected" : ""}`}
      style={{
        minWidth: data.shape.width,
        minHeight: data.shape.height,
        fontSize: data.shape.fontSize ?? 16,
        color: themedTextColor(data.shape.color),
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setEditing(true);
      }}
    >
      <NodeResizer
        isVisible={selected && !editing}
        minWidth={40}
        minHeight={20}
        onResize={(_e, params) => {
          updateShapeBounds(id, params.x, params.y, params.width, params.height, {
            coalesceKey: `resize:${id}`,
          });
        }}
      />
      {editing ? (
        <input
          ref={inputRef}
          className="text-node-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setDraft(data.shape.text ?? "");
              setEditing(false);
            }
          }}
          style={{
            fontSize: data.shape.fontSize ?? 16,
            color: themedTextColor(data.shape.color),
          }}
        />
      ) : (
        <span>{data.shape.text || "Text"}</span>
      )}
    </div>
  );
}

export const TextNode = memo(TextNodeImpl);

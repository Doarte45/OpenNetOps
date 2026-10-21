import type { DragEvent } from "react";
import { SYMBOLS } from "./symbols";
import { useTopology } from "./topologyStore";

export const PALETTE_DRAG_MIME = "application/x-onops-kind";

interface Props {
  /** Icons only, for narrow windows; labels move to the tooltip. */
  compact?: boolean;
}

export function NodePalette({ compact = false }: Props) {
  const setToolMode = useTopology((s) => s.setToolMode);

  function onDragStart(e: DragEvent<HTMLDivElement>, kind: string) {
    e.dataTransfer.setData(PALETTE_DRAG_MIME, kind);
    e.dataTransfer.effectAllowed = "move";
    // Adding a device implies the user wants to place/select it next, so
    // pre-emptively switch to select. This also prevents the active tool
    // (rect/circle/text) from interpreting incidental clicks on the canvas
    // around the drop as shape-creation gestures.
    setToolMode("select");
  }

  return (
    <div className={`palette${compact ? " compact" : ""}`}>
      {!compact && <div className="palette-header">Devices</div>}
      {SYMBOLS.map((s) => (
        <div
          key={s.kind}
          className="palette-item"
          draggable
          onDragStart={(e) => onDragStart(e, s.kind)}
          title={`Drag to add ${s.label}`}
        >
          <img src={s.symbol} alt={s.label} draggable={false} />
          {!compact && <span>{s.label}</span>}
        </div>
      ))}
      {!compact && (
        <div className="palette-hint">
          Drag onto canvas. Drag from one node to another to draw a link.
        </div>
      )}
    </div>
  );
}

import type { DragEvent } from "react";
import { SYMBOLS } from "./symbols";

export const PALETTE_DRAG_MIME = "application/x-onops-kind";

export function NodePalette() {
  function onDragStart(e: DragEvent<HTMLDivElement>, kind: string) {
    e.dataTransfer.setData(PALETTE_DRAG_MIME, kind);
    e.dataTransfer.effectAllowed = "move";
  }

  return (
    <div className="palette">
      <div className="palette-header">Devices</div>
      {SYMBOLS.map((s) => (
        <div
          key={s.kind}
          className="palette-item"
          draggable
          onDragStart={(e) => onDragStart(e, s.kind)}
          title={`Drag to add ${s.label}`}
        >
          <img src={s.symbol} alt={s.label} draggable={false} />
          <span>{s.label}</span>
        </div>
      ))}
      <div className="palette-hint">
        Drag onto canvas. Drag from one node to another to draw a link.
      </div>
    </div>
  );
}

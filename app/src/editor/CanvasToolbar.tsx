import { useEffect } from "react";
import { useTopology, type ToolMode } from "./topologyStore";

interface ToolDef {
  mode: ToolMode;
  label: string;
  glyph: string;
  hint: string;
  key: string;
}

const TOOLS: ToolDef[] = [
  { mode: "select", label: "Select", glyph: "↖", hint: "Select / rubber-band (1)", key: "1" },
  { mode: "pan",    label: "Pan",    glyph: "✋", hint: "Hand / pan canvas (2)",   key: "2" },
  { mode: "rect",   label: "Rect",   glyph: "▭", hint: "Add rectangle (3)",       key: "3" },
  { mode: "circle", label: "Circle", glyph: "◯", hint: "Add ellipse (4)",         key: "4" },
  { mode: "text",   label: "Text",   glyph: "T", hint: "Add text label (5)",      key: "5" },
  { mode: "link",   label: "Link",   glyph: "⤭", hint: "Connect devices (6 / L)", key: "6" },
];

export function CanvasToolbar() {
  const toolMode = useTopology((s) => s.toolMode);
  const setToolMode = useTopology((s) => s.setToolMode);
  const removeSelected = useTopology((s) => s.removeSelected);
  const selectionCount = useTopology((s) => s.selection.length);
  const linkSourceId = useTopology((s) => s.linkSourceId);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // L is an alias for the Link tool, since it doubles as a natural mnemonic.
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        setToolMode("link");
        return;
      }
      const tool = TOOLS.find((t) => t.key === e.key);
      if (tool) {
        e.preventDefault();
        setToolMode(tool.mode);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setToolMode]);

  return (
    <div className="canvas-toolbar">
      {TOOLS.map((t) => (
        <button
          key={t.mode}
          className={`tool-btn ${toolMode === t.mode ? "active" : ""}`}
          title={t.hint}
          onClick={() => setToolMode(t.mode)}
        >
          <span className="tool-glyph">{t.glyph}</span>
          <span className="tool-key">{t.key}</span>
        </button>
      ))}
      <div className="tool-sep" />
      <button
        className="tool-btn"
        title="Delete selected (Del)"
        onClick={() => removeSelected()}
        disabled={selectionCount === 0}
      >
        <span className="tool-glyph">🗑</span>
      </button>
      <span className="tool-hint">
        {toolMode === "select" && "Drag on empty canvas to select multiple. Shift-click to add/remove."}
        {toolMode === "pan" && "Drag to pan the canvas."}
        {toolMode === "rect" && "Click on the canvas to place a rectangle."}
        {toolMode === "circle" && "Click on the canvas to place an ellipse."}
        {toolMode === "text" && "Click on the canvas to place a text label. Double-click to edit."}
        {toolMode === "link" && !linkSourceId && "Click a device to start a link."}
        {toolMode === "link" && linkSourceId && "Click the second device to finish. Esc to cancel."}
      </span>
    </div>
  );
}

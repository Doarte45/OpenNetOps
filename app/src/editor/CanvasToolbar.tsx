import { useEffect, type ReactNode } from "react";
import { DESKTOP_ONLY, has } from "../lib/features";
import { useTopology, type ToolMode } from "./topologyStore";
import {
  IconEllipse,
  IconHand,
  IconLink,
  IconRect,
  IconSelect,
  IconText,
} from "../ui/icons";

/** Tools that change the Topology, not just the view. */
const drawsOn = (mode: ToolMode) => mode !== "select" && mode !== "pan";

interface ToolDef {
  mode: ToolMode;
  label: string;
  icon: ReactNode;
  key: string;
}

const TOOLS: ToolDef[] = [
  { mode: "select", label: "Select", icon: <IconSelect />, key: "1" },
  { mode: "pan",    label: "Pan",    icon: <IconHand />,   key: "2" },
  { mode: "link",   label: "Link devices", icon: <IconLink />, key: "6 / L" },
  { mode: "rect",   label: "Rectangle", icon: <IconRect />, key: "3" },
  { mode: "circle", label: "Ellipse", icon: <IconEllipse />, key: "4" },
  { mode: "text",   label: "Text",   icon: <IconText />,   key: "5" },
];

/** Floating tool dock at the top of the canvas, plus a contextual hint for
 *  the active tool along the bottom edge. */
export function CanvasToolbar() {
  const toolMode = useTopology((s) => s.toolMode);
  const setToolMode = useTopology((s) => s.setToolMode);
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
      const tool = TOOLS.find((t) => t.key.split(" / ")[0] === e.key);
      if (tool) {
        e.preventDefault();
        setToolMode(tool.mode);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setToolMode]);

  const hint =
    toolMode === "pan" ? "Drag to pan the canvas"
    : toolMode === "rect" ? "Click the canvas to place a rectangle"
    : toolMode === "circle" ? "Click the canvas to place an ellipse"
    : toolMode === "text" ? "Click the canvas to place a label · double-click to edit"
    : toolMode === "link" && !linkSourceId ? "Click a device to start a link"
    : toolMode === "link" ? "Click a second device to finish · Esc to cancel"
    : null;

  return (
    <>
      <div className="canvas-toolbar" role="toolbar" aria-label="Canvas tools">
        {TOOLS.map((t, i) => (
          <span key={t.mode} style={{ display: "contents" }}>
            {i === 3 && <div className="tool-sep" />}
            <button
              className={`tool-btn${toolMode === t.mode ? " active" : ""}`}
              title={drawsOn(t.mode) && !has("editing") ? `${t.label}: ${DESKTOP_ONLY.toLowerCase()}` : `${t.label} (${t.key})`}
              aria-label={t.label}
              disabled={drawsOn(t.mode) && !has("editing")}
              aria-pressed={toolMode === t.mode}
              onClick={() => setToolMode(t.mode)}
            >
              {t.icon}
            </button>
          </span>
        ))}
      </div>
      {hint && <div className="canvas-hint" key={hint}>{hint}</div>}
    </>
  );
}

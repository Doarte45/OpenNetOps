import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { PALETTE_GROUPS } from "../lib/kinds";
import { PLACEABLE_SYMBOLS } from "./symbols";
import { useTopology } from "./topologyStore";
import { IconSearch } from "../ui/icons";
import { DeviceIcon } from "./DeviceIcon";

export const PALETTE_DRAG_MIME = "application/x-onops-kind";

export function NodePalette({ header }: { header: ReactNode }) {
  const setToolMode = useTopology((s) => s.setToolMode);
  const [query, setQuery] = useState("");

  function onDragStart(e: DragEvent<HTMLDivElement>, kind: string) {
    e.dataTransfer.setData(PALETTE_DRAG_MIME, kind);
    e.dataTransfer.effectAllowed = "move";
    // Adding a device implies the user wants to place/select it next, so
    // pre-emptively switch to select. This also prevents the active tool
    // (rect/circle/text) from interpreting incidental clicks on the canvas
    // around the drop as shape-creation gestures.
    setToolMode("select");
  }

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (s: (typeof PLACEABLE_SYMBOLS)[number]) =>
      !q || s.label.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    return PALETTE_GROUPS.map((label) => ({
      label,
      items: PLACEABLE_SYMBOLS.filter((s) => s.group === label && match(s)),
    })).filter((g) => g.items.length > 0);
  }, [query]);

  return (
    <div className="side-panel">
      {header}
      <div className="palette-search">
        <IconSearch size={13} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter devices"
          aria-label="Filter devices"
        />
      </div>
      <div className="side-panel-body palette">
        {sections.length === 0 && <div className="palette-empty">No devices match “{query}”.</div>}
        {sections.map((g) => (
          <div key={g.label} className="palette-group">
            <div className="palette-group-label">{g.label}</div>
            {g.items.map((s) => (
              <div
                key={s.kind}
                className="palette-item"
                draggable
                onDragStart={(e) => onDragStart(e, s.kind)}
                title={`Drag to add a ${s.label}`}
              >
                <DeviceIcon sym={s} />
                <span className="palette-item-text">
                  <span className="palette-item-label">{s.label}</span>
                  <span className="palette-item-desc">{s.description}</span>
                </span>
              </div>
            ))}
          </div>
        ))}
        <div className="palette-hint">
          Drag a device onto the canvas. Press <span className="kbd">L</span> for the Link tool to
          connect two devices.
        </div>
      </div>
    </div>
  );
}

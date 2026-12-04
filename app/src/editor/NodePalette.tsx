import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { PLACEABLE_SYMBOLS } from "./symbols";
import { useTopology } from "./topologyStore";
import { IconSearch } from "../ui/icons";
import { DeviceIcon } from "./DeviceIcon";

export const PALETTE_DRAG_MIME = "application/x-onops-kind";

/** Palette sections, in display order. Kinds not listed fall into "Other". */
const GROUPS: { label: string; kinds: string[] }[] = [
  { label: "Routing & switching", kinds: ["router", "switch", "multilayer_switch"] },
  { label: "Security", kinds: ["firewall", "asa", "nat"] },
  { label: "Endpoints & external", kinds: ["computer", "server", "cloud"] },
];

const DESCRIPTION: Record<string, string> = {
  router: "Layer 3 routing",
  switch: "Layer 2 switching",
  multilayer_switch: "Switching + routing",
  firewall: "Stateful filtering",
  asa: "Cisco ASA appliance",
  nat: "Address translation",
  computer: "End host: Linux, Windows or VPCS",
  server: "Server: Linux or Windows",
  cloud: "External network",
};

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
    const match = (kind: string) => {
      const s = PLACEABLE_SYMBOLS.find((x) => x.kind === kind);
      return !!s && (!q || s.label.toLowerCase().includes(q) || (DESCRIPTION[kind] ?? "").toLowerCase().includes(q));
    };
    const listed = new Set(GROUPS.flatMap((g) => g.kinds));
    const groups = [...GROUPS, { label: "Other", kinds: PLACEABLE_SYMBOLS.map((s) => s.kind).filter((k) => !listed.has(k)) }];
    return groups
      .map((g) => ({ label: g.label, items: g.kinds.filter(match).map((k) => PLACEABLE_SYMBOLS.find((s) => s.kind === k)!) }))
      .filter((g) => g.items.length > 0);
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
                  <span className="palette-item-desc">{DESCRIPTION[s.kind] ?? s.nodeType}</span>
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

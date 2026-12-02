// The searchable list of Devices a Terminal session can be opened on.
import { useMemo, useState } from "react";
import { IconSearch } from "../ui/icons";
import { TRANSPORT_LABEL, type TerminalDevice } from "../lib/terminalDevices";

interface Props {
  devices: TerminalDevice[];
  onPick(device: string): void;
  /** Start a stopped GNS3 node. */
  onStart(nodeId: string): void;
  /** Escape or a click elsewhere (popover only). */
  onDismiss?(): void;
}

export function DevicePicker({ devices, onPick, onStart, onDismiss }: Props) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits = q
      ? devices.filter((d) => d.name.toLowerCase().includes(q) || d.vendor.toLowerCase().includes(q))
      : devices;
    // Reachable ones first, each group in canvas order.
    return [...hits.filter((d) => !d.unavailable), ...hits.filter((d) => d.unavailable)];
  }, [devices, query]);
  const first = shown.find((d) => !d.unavailable);

  return (
    <div className="terminal-picker">
      <label className="terminal-picker-search">
        <IconSearch size={13} />
        <input
          autoFocus
          placeholder="Open a terminal on…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && first) onPick(first.name);
            else if (e.key === "Escape") onDismiss?.();
          }}
        />
      </label>
      {devices.length === 0 ? (
        <div className="terminal-picker-empty">This Topology has no Devices yet.</div>
      ) : shown.length === 0 ? (
        <div className="terminal-picker-empty">No Device matches “{query}”.</div>
      ) : (
        <ul className="terminal-picker-list" role="listbox">
          {shown.map((d) => (
            <li key={d.name} className="terminal-picker-row">
              <button
                className="terminal-picker-item"
                disabled={!!d.unavailable}
                title={d.unavailable}
                onClick={() => onPick(d.name)}
              >
                <span className="terminal-picker-name">{d.name}</span>
                <span className="terminal-picker-vendor">{d.vendor}</span>
                <span className={`terminal-badge ${d.transport}`}>{TRANSPORT_LABEL[d.transport]}</span>
                {d.unavailable && <span className="terminal-picker-reason">{d.unavailable}</span>}
              </button>
              {d.startable && (
                <button className="terminal-text-btn" disabled={d.starting} onClick={() => onStart(d.startable!)}>
                  {d.starting ? "Starting…" : "Start"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

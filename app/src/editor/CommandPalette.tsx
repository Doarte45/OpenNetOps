import { useEffect, useMemo, useRef, useState } from "react";

export interface Command {
  id: string;
  title: string;
  /** Category label shown as a faint prefix and used for filtering. */
  group: string;
  /** Optional pre-formatted shortcut, rendered as a kbd chip. */
  shortcut?: string;
  /** Whether the command is currently actionable. Disabled rows are skipped
   *  by keyboard navigation and not runnable. */
  disabled?: boolean;
  run(): void;
}

interface Props {
  commands: Command[];
  onClose(): void;
}

/** Searchable, keyboard-drivable command launcher. Reuses the app's
 *  `.modal-overlay` shell; the inner `.command-palette` is its own layout. */
export function CommandPalette({ commands, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = commands.filter((c) => !c.disabled);
    if (!q) return pool;
    return pool.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || c.group.toLowerCase().includes(q),
    );
  }, [commands, query]);

  // Keep the active index in range as the filtered list shrinks/grows.
  useEffect(() => {
    setActive((i) => Math.min(i, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Scroll the active row into view as the user arrows through the list.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${active}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function runAt(index: number) {
    const cmd = filtered[index];
    if (!cmd) return;
    onClose();
    cmd.run();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) =>
        filtered.length ? (i - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      runAt(active);
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div
        className="command-palette"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <input
          ref={inputRef}
          className="command-palette-input"
          placeholder="Type a command…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
        />
        <div className="command-palette-list" ref={listRef}>
          {filtered.length === 0 && (
            <div className="command-palette-empty">No matching commands</div>
          )}
          {filtered.map((cmd, i) => (
            <button
              key={cmd.id}
              data-index={i}
              className={`command-palette-row ${i === active ? "active" : ""}`}
              onMouseMove={() => setActive(i)}
              onClick={() => runAt(i)}
            >
              <span className="command-palette-group">{cmd.group}</span>
              <span className="command-palette-title">{cmd.title}</span>
              {cmd.shortcut && <span className="kbd">{cmd.shortcut}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

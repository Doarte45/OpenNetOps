import { useEffect, useMemo, useRef, useState } from "react";
import { IconSearch } from "../ui/icons";

/** "Ctrl+Shift+S" → separate keycaps; "6 / L" keeps its alternatives. */
function Keys({ shortcut }: { shortcut: string }) {
  return (
    <span className="keys">
      {shortcut.split(" / ").map((alt, i) => (
        <span key={i} className="keys-alt">
          {i > 0 && <span className="keys-or">or</span>}
          {alt.split("+").map((k) => (
            <span key={k} className="kbd">{k}</span>
          ))}
        </span>
      ))}
    </span>
  );
}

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
        <div className="command-palette-search">
          <IconSearch size={15} />
          <input
            ref={inputRef}
            className="command-palette-input"
            placeholder="Search commands…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
          />
        </div>
        <div className="command-palette-list" ref={listRef}>
          {filtered.length === 0 && (
            <div className="command-palette-empty">No matching commands</div>
          )}
          {filtered.map((cmd, i) => (
            <div key={cmd.id} style={{ display: "contents" }}>
              {(i === 0 || filtered[i - 1].group !== cmd.group) && (
                <div className="command-palette-heading">{cmd.group}</div>
              )}
              <button
                data-index={i}
                className={`command-palette-row ${i === active ? "active" : ""}`}
                onMouseMove={() => setActive(i)}
                onClick={() => runAt(i)}
              >
                <span className="command-palette-title">{cmd.title}</span>
                {cmd.shortcut && <Keys shortcut={cmd.shortcut} />}
              </button>
            </div>
          ))}
        </div>
        <div className="command-palette-footer">
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> navigate</span>
          <span><span className="kbd">Enter</span> run</span>
          <span><span className="kbd">Esc</span> close</span>
        </div>
      </div>
    </div>
  );
}

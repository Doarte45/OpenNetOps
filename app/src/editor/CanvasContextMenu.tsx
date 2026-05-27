import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type ContextMenuAction =
  | "copy"
  | "cut"
  | "paste"
  | "duplicate"
  | "front"
  | "forward"
  | "backward"
  | "back"
  | "delete";

export type ContextMenuTarget = "item" | "pane";

interface Props {
  x: number;
  y: number;
  target: ContextMenuTarget;
  hasClipboard: boolean;
  onAction(action: ContextMenuAction): void;
  onClose(): void;
}

interface Item {
  action: ContextMenuAction;
  label: string;
  kbd?: string;
  disabled?: boolean;
}

export function CanvasContextMenu({
  x,
  y,
  target,
  hasClipboard,
  onAction,
  onClose,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  // Close on outside click, Escape, scroll, or wheel.
  useEffect(() => {
    function onDocMouseDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    function onScroll() {
      onClose();
    }
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("wheel", onScroll, { passive: true });
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("wheel", onScroll);
    };
  }, [onClose]);

  // Clamp inside viewport once the menu has rendered and we know its size.
  useLayoutEffect(() => {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const maxX = window.innerWidth - r.width - 4;
    const maxY = window.innerHeight - r.height - 4;
    const nx = Math.max(4, Math.min(x, maxX));
    const ny = Math.max(4, Math.min(y, maxY));
    if (nx !== pos.x || ny !== pos.y) setPos({ x: nx, y: ny });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x, y]);

  const items: Item[] =
    target === "item"
      ? [
          { action: "copy", label: "Copy", kbd: "Ctrl+C" },
          { action: "cut", label: "Cut", kbd: "Ctrl+X" },
          { action: "paste", label: "Paste", kbd: "Ctrl+V", disabled: !hasClipboard },
          { action: "duplicate", label: "Duplicate", kbd: "Ctrl+D" },
          { action: "front", label: "Bring to Front" },
          { action: "forward", label: "Bring Forward" },
          { action: "backward", label: "Send Backward" },
          { action: "back", label: "Send to Back" },
          { action: "delete", label: "Delete", kbd: "Del" },
        ]
      : [{ action: "paste", label: "Paste", kbd: "Ctrl+V", disabled: !hasClipboard }];

  // Insert separators between logical groups for the item menu.
  const groups: Item[][] =
    target === "item"
      ? [items.slice(0, 4), items.slice(4, 8), items.slice(8)]
      : [items];

  return (
    <div
      ref={ref}
      className="canvas-context-menu"
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {groups.map((group, gi) => (
        <div key={gi} className="canvas-context-menu-group">
          {gi > 0 && <div className="canvas-context-menu-sep" />}
          {group.map((it) => (
            <button
              key={it.action}
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                if (it.disabled) return;
                onAction(it.action);
                onClose();
              }}
            >
              <span>{it.label}</span>
              {it.kbd && <span className="kbd">{it.kbd}</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

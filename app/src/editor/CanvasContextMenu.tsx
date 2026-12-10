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
  | "delete"
  | { kind: "quick_action"; actionId: string }
  | { kind: "terminal" }
  | { kind: "gns3"; action: "start" | "stop" | "reload"; nodeIds: string[] };

/** GNS3 node ids in the selection that can be started (stopped or paused)
 *  and that are running (can be stopped or reloaded). */
export interface Gns3PowerChoice {
  start: string[];
  running: string[];
}

export type ContextMenuTarget = "item" | "pane";

/** A right-click quick action surfaced from the canvas. Caller passes a list
 *  of these when the right-clicked target is a device node, and the menu
 *  renders them as a "Quick actions" submenu. */
export interface QuickActionEntry {
  id: string;
  label: string;
  /** "show" or "config" — config templates get a warning prefix in the
   *  label so the user notices before approving. */
  mode: "show" | "config";
}

interface Props {
  x: number;
  y: number;
  target: ContextMenuTarget;
  hasClipboard: boolean;
  /** Device-only quick actions shown as a submenu. Empty when the right-
   *  clicked target is not a device node or has no templates for its vendor. */
  quickActions: QuickActionEntry[];
  /** Display name used in the submenu header, e.g. "Quick actions on R1". */
  quickActionsLabel: string | null;
  /** The right-clicked Device, offered "Open terminal"; null otherwise. */
  device: string | null;
  /** Selected GNS3 nodes to offer Start/Stop/Reload on; omitted when none. */
  gns3Power?: Gns3PowerChoice;
  onAction(action: ContextMenuAction): void;
  onClose(): void;
}

interface Item {
  action: ContextMenuAction;
  label: string;
  kbd?: string;
  disabled?: boolean;
  /** When set, hovering the item opens a submenu containing these entries.
   *  The parent item's onAction is ignored (the submenu items dispatch). */
  submenu?: Item[];
}

export function CanvasContextMenu({
  x,
  y,
  target,
  hasClipboard,
  quickActions,
  quickActionsLabel,
  device,
  gns3Power,
  onAction,
  onClose,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const submenuHostRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  // Drives submenu visibility + viewport-aware flipping from JS instead of a
  // pure CSS `:hover` rule, so we can measure the submenu and flip it back
  // into view when it would overflow the bottom/right edge of the window.
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [submenuFlip, setSubmenuFlip] = useState({ up: false, left: false });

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

  // Measure the submenu (kept mounted with visibility:hidden so it has real
  // dimensions) and decide whether to flip it up/left to stay on-screen. Uses
  // the same 4px viewport margin as the main-menu clamp above.
  function openSubmenu() {
    const host = submenuHostRef.current;
    const sub = submenuRef.current;
    if (host && sub) {
      const hostRect = host.getBoundingClientRect();
      const subW = sub.offsetWidth;
      const subH = sub.offsetHeight;
      const up = hostRect.top + subH > window.innerHeight - 4;
      const left = hostRect.right + subW > window.innerWidth - 4;
      setSubmenuFlip({ up, left });
    }
    setSubmenuOpen(true);
  }
  function closeSubmenu() {
    setSubmenuOpen(false);
  }

  const quickActionItems: Item[] =
    target === "item" && quickActions.length > 0 && quickActionsLabel
      ? [
          {
            // The parent item's own action is never dispatched; the submenu
            // items handle dispatch. We still need an action value to satisfy
            // the type — use a sentinel "paste" disabled at the parent level.
            action: "paste",
            label: `Quick actions on ${quickActionsLabel}`,
            submenu: quickActions.map((qa) => ({
              action: { kind: "quick_action", actionId: qa.id } as ContextMenuAction,
              label: qa.mode === "config" ? `⚠ ${qa.label}` : qa.label,
            })),
          },
        ]
      : [];

  const editGroup: Item[] =
    target === "item"
      ? [
          { action: "copy", label: "Copy", kbd: "Ctrl+C" },
          { action: "cut", label: "Cut", kbd: "Ctrl+X" },
          { action: "paste", label: "Paste", kbd: "Ctrl+V", disabled: !hasClipboard },
          { action: "duplicate", label: "Duplicate", kbd: "Ctrl+D" },
        ]
      : [{ action: "paste", label: "Paste", kbd: "Ctrl+V", disabled: !hasClipboard }];

  const stackGroup: Item[] =
    target === "item"
      ? [
          { action: "front", label: "Bring to Front" },
          { action: "forward", label: "Bring Forward" },
          { action: "backward", label: "Send Backward" },
          { action: "back", label: "Send to Back" },
        ]
      : [];

  const deleteGroup: Item[] =
    target === "item" ? [{ action: "delete", label: "Delete", kbd: "Del" }] : [];

  const terminalItems: Item[] =
    target === "item" && device ? [{ action: { kind: "terminal" }, label: `Open terminal on ${device}` }] : [];

  const powerItems: Item[] = target === "item" && gns3Power ? gns3PowerItems(gns3Power) : [];

  const groups: Item[][] = [terminalItems, powerItems, editGroup, stackGroup, deleteGroup, quickActionItems].filter(
    (g) => g.length > 0,
  );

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
          {group.map((it, ii) => {
            const key = `${gi}-${ii}`;
            if (it.submenu) {
              return (
                <div
                  key={key}
                  ref={submenuHostRef}
                  className={`canvas-context-menu-submenu-host${
                    submenuOpen && submenuFlip.left ? " flip-left" : ""
                  }`}
                  onMouseEnter={openSubmenu}
                  onFocus={openSubmenu}
                  onMouseLeave={closeSubmenu}
                  onBlur={closeSubmenu}
                >
                  <button role="menuitem" className="has-submenu" disabled={it.disabled}>
                    <span>{it.label}</span>
                    <span className="kbd">›</span>
                  </button>
                  <div
                    ref={submenuRef}
                    className={`canvas-context-menu canvas-context-menu-submenu${
                      submenuOpen ? " open" : ""
                    }${submenuFlip.up ? " flip-up" : ""}${submenuFlip.left ? " flip-left" : ""}`}
                    role="menu"
                  >
                    {it.submenu.map((sub, si) => (
                      <button
                        key={`${key}-${si}`}
                        role="menuitem"
                        disabled={sub.disabled}
                        onClick={() => {
                          if (sub.disabled) return;
                          onAction(sub.action);
                          onClose();
                        }}
                      >
                        <span>{sub.label}</span>
                        {sub.kbd && <span className="kbd">{sub.kbd}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              );
            }
            return (
              <button
                key={key}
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
            );
          })}
        </div>
      ))}
    </div>
  );
}

const devices = (n: number) => `${n} device${n === 1 ? "" : "s"}`;

/** Start/Stop/Reload entries, each counting only the nodes it applies to. */
export function gns3PowerItems({ start, running }: Gns3PowerChoice): Item[] {
  const items: Item[] = [];
  if (start.length > 0) {
    items.push({ action: { kind: "gns3", action: "start", nodeIds: start }, label: `Start ${devices(start.length)}` });
  }
  if (running.length > 0) {
    items.push(
      { action: { kind: "gns3", action: "stop", nodeIds: running }, label: `Stop ${devices(running.length)}` },
      { action: { kind: "gns3", action: "reload", nodeIds: running }, label: `Reload ${devices(running.length)}` },
    );
  }
  return items;
}

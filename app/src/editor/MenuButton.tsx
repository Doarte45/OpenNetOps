import { useEffect, useRef, useState, type ReactNode } from "react";

export interface MenuItem {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  /** Draw a divider above this item. */
  separator?: boolean;
  /** Render in the danger color (e.g. Delete). */
  danger?: boolean;
  run(): void;
}

/** A title-bar menu (Edit, View, Help…) styled like the File menu. */
export function MenuButton({
  label,
  items,
  ariaLabel,
  align = "left",
  className = "file-menu-button",
}: {
  label: ReactNode;
  items: MenuItem[];
  ariaLabel?: string;
  /** Which edge of the button the popover lines up with. */
  align?: "left" | "right";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="file-menu" ref={rootRef}>
      <button
        className={`${className}${open ? " active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-label={ariaLabel}
        title={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {label}
      </button>
      {open && (
        <div className={`file-menu-popover${align === "right" ? " align-right" : ""}`} role="menu">
          {items.map((item) => (
            <div key={item.label} style={{ display: "contents" }}>
              {item.separator && <div className="menu-sep" />}
              <button
                role="menuitem"
                className={item.danger ? "danger" : undefined}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  item.run();
                }}
              >
                <span>{item.label}</span>
                {item.shortcut && <span className="kbd">{item.shortcut}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

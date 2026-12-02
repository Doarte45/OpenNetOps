// The app's dropdown, in place of a native <select> (whose open list the OS
// draws and CSS can't reach). Closed, it is a form field; open, its list looks
// like the File menu, and the current value is marked like the reasoning-level
// picker's. Keyboard and ARIA follow the "select-only combobox" pattern: focus
// stays on the field, and the list's active option is its activedescendant.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { IconChevronDown } from "./icons";
import "./select.css";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** A muted note on the right of the option, like a menu item's shortcut. */
  hint?: string;
  disabled?: boolean;
}

/** Options under a heading that can't be picked. */
export interface SelectGroup<T extends string = string> {
  group: string;
  options: SelectOption<T>[];
}

export type SelectItem<T extends string = string> = SelectOption<T> | SelectGroup<T>;

/** Space between the field and its list, and kept clear at the window's edge. */
const GAP = 4;
const EDGE = 8;
/** Keys typed within this long of each other search as one word. */
const TYPEAHEAD_MS = 700;

export function Select<T extends string>({
  value,
  items,
  onChange,
  placeholder,
  disabled,
  compact,
  ariaLabel,
}: {
  value: T;
  items: SelectItem<T>[];
  onChange(value: T): void;
  /** Shown when `value` matches no option. */
  placeholder?: string;
  disabled?: boolean;
  /** A smaller field, for filter rows. */
  compact?: boolean;
  ariaLabel?: string;
}) {
  const options = useMemo(() => items.flatMap((it) => ("group" in it ? it.options : [it])), [items]);
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<{ style: CSSProperties; up: boolean } | null>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const id = useId();
  const optionId = (i: number) => `${id}-option-${i}`;

  /** The next pickable option from `from` (inclusive) in direction `dir`, or -1. */
  function pickable(from: number, dir: 1 | -1): number {
    for (let i = from; i >= 0 && i < options.length; i += dir) if (!options[i].disabled) return i;
    return -1;
  }

  function show() {
    if (disabled) return;
    setActive(selected && !selected.disabled ? selectedIndex : pickable(0, 1));
    setPlace(null);
    setOpen(true);
  }

  function hide() {
    setOpen(false);
    fieldRef.current?.focus();
  }

  function choose(i: number) {
    const o = options[i];
    if (!o || o.disabled) return;
    hide();
    if (o.value !== value) onChange(o.value);
  }

  /** The option a typed letter jumps to: repeating one letter cycles through
   *  its matches, several letters in a row spell out a label. */
  function typeAhead(key: string): number {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > TYPEAHEAD_MS ? key : t.text + key;
    t.at = now;
    const query = t.text.toLowerCase();
    const current = open ? active : selectedIndex;
    const start = query.length === 1 ? current + 1 : Math.max(current, 0);
    for (let k = 0; k < options.length; k++) {
      const i = (start + k) % options.length;
      if (!options[i].disabled && options[i].label.toLowerCase().startsWith(query)) return i;
    }
    return -1;
  }

  function onKeyDown(e: KeyboardEvent) {
    const typedChar = e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      } else if (typedChar) {
        // Like a native select: typing on the closed field changes the value.
        const i = typeAhead(e.key);
        if (i >= 0 && options[i].value !== value) onChange(options[i].value);
      }
      return;
    }
    const move = (i: number) => {
      e.preventDefault();
      if (i >= 0) setActive(i);
    };
    if (e.key === "ArrowDown") move(pickable(active + 1, 1));
    else if (e.key === "ArrowUp") move(pickable(active - 1, -1));
    else if (e.key === "Home" || e.key === "PageUp") move(pickable(0, 1));
    else if (e.key === "End" || e.key === "PageDown") move(pickable(options.length - 1, -1));
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape") {
      // Closing the list is all Escape does here: not deselecting the node too.
      e.preventDefault();
      e.stopPropagation();
      hide();
    } else if (e.key === "Tab") setOpen(false);
    else if (typedChar) move(typeAhead(e.key));
  }

  // Place the list on the field: below it, or above it when there's more room
  // there, scrolling inside whichever space it gets. It is fixed to the window
  // (in a portal), so a scrolling panel can't clip it.
  useLayoutEffect(() => {
    if (!open || place) return;
    const field = fieldRef.current!.getBoundingClientRect();
    const list = listRef.current!;
    const below = window.innerHeight - field.bottom - GAP - EDGE;
    const above = field.top - GAP - EDGE;
    const up = list.scrollHeight > below && above > below;
    const width = Math.max(list.offsetWidth, field.width);
    const left = Math.max(EDGE, Math.min(field.left, window.innerWidth - EDGE - width));
    setPlace({
      up,
      style: {
        left,
        minWidth: field.width,
        maxWidth: window.innerWidth - 2 * EDGE,
        maxHeight: up ? above : below,
        ...(up ? { bottom: window.innerHeight - field.top + GAP } : { top: field.bottom + GAP }),
      },
    });
  }, [open, place]);

  // Close when the user clicks elsewhere, or when the field moves out from
  // under the list (a panel scrolls, the window resizes).
  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (fieldRef.current?.contains(t) || listRef.current?.contains(t));
    const onPointer = (e: MouseEvent) => !inside(e.target) && setOpen(false);
    const onScroll = (e: Event) => !inside(e.target) && setOpen(false);
    const onResize = () => setOpen(false);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  useEffect(() => {
    if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
    // optionId only depends on the stable id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  let index = -1;
  const renderOption = (o: SelectOption<T>) => {
    const i = ++index;
    const isSelected = i === selectedIndex;
    return (
      <div
        key={o.value}
        id={optionId(i)}
        role="option"
        aria-selected={isSelected}
        aria-disabled={o.disabled || undefined}
        className={`select-option${i === active ? " active" : ""}${isSelected ? " selected" : ""}`}
        onMouseEnter={() => !o.disabled && setActive(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => choose(i)}
      >
        <span>
          {isSelected ? "✓ " : ""}
          {o.label}
        </span>
        {o.hint && <span className="select-option-hint">{o.hint}</span>}
      </div>
    );
  };

  return (
    <>
      <button
        type="button"
        ref={fieldRef}
        className={`select-field${compact ? " compact" : ""}`}
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        disabled={disabled}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onKeyDown}
      >
        <span className={`select-value${selected ? "" : " placeholder"}`}>
          {selected?.label ?? placeholder ?? ""}
        </span>
        <IconChevronDown size={12} className="select-chevron" aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={listRef}
            id={`${id}-list`}
            role="listbox"
            aria-label={ariaLabel}
            className={`select-list${place?.up ? " up" : ""}${place ? "" : " measuring"}`}
            style={place?.style}
          >
            {items.map((it) =>
              "group" in it ? (
                <div key={`group:${it.group}`} role="group" aria-label={it.group}>
                  <div className="select-group" aria-hidden="true">
                    {it.group}
                  </div>
                  {it.options.map(renderOption)}
                </div>
              ) : (
                renderOption(it)
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

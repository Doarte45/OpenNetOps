import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { AgentHarness } from "../types/harness";
import { IconChevronRight } from "../ui/icons";
import { searchModels, type PickerRow } from "./models";
import { ModelRow } from "./ModelRow";
import { useModels } from "./modelStore";

/** A picker row plus the harness it belongs to (lists may mix harnesses). */
export interface PickerEntry extends PickerRow {
  harness: AgentHarness;
}

export interface PickerLists {
  favorites: PickerEntry[];
  others: PickerEntry[];
  legacy: PickerEntry[];
}

export const entryKey = (e: PickerEntry) => `${e.harness}:${e.option.id}`;

interface Props {
  /** "popover" (composer) autofocuses the search box; "inline" (Settings)
   *  shows the catalog footer. */
  variant: "popover" | "inline";
  placeholder: string;
  /** Rows matching the search query. */
  search(query: string): PickerLists;
  /** Heading for the non-favorite rows when not searching. */
  othersLabel: string;
  isSelected(e: PickerEntry): boolean;
  isFavorite(e: PickerEntry): boolean;
  /** Ctrl+N shortcut shown on the row, 0 for none. */
  shortcutOf(e: PickerEntry): number;
  /** Why the row can't be picked, or undefined when it can. */
  disabledReason?(e: PickerEntry): string | undefined;
  /** Show each row's harness mark (lists that mix harnesses). */
  tagged?: boolean;
  onPick(e: PickerEntry): void;
  onToggleFavorite(e: PickerEntry): void;
  /** Runs first on every key press; preventDefault() to claim the key. */
  onKeyDown?(e: React.KeyboardEvent<HTMLElement>): void;
  emptyText: string;
  footer?: ReactNode;
  searchRef?: RefObject<HTMLInputElement | null>;
}

/** Searchable model list, favorites pinned on top and legacy models folded
 *  away. Keyboard: arrows move, Enter picks. Shared by the composer's model
 *  popover and the Models list in Settings. */
export function ModelPicker(props: Props) {
  const [query, setQuery] = useState("");
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const { search } = props;

  const results = useMemo(() => search(query), [search, query]);
  // Legacy models stay folded away unless opened, or a search matches them.
  const searching = query.trim() !== "";
  const showLegacy = results.legacy.length > 0 && (legacyOpen || searching);
  const rows = useMemo(
    () => [...results.favorites, ...results.others, ...(showLegacy ? results.legacy : [])],
    [results, showLegacy],
  );

  useEffect(() => {
    setActive((i) => Math.min(i, Math.max(0, rows.length - 1)));
  }, [rows.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function pick(e: PickerEntry) {
    if (!props.disabledReason?.(e)) props.onPick(e);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    props.onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (rows.length ? (i + 1) % rows.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = rows[active];
      if (row) pick(row);
    }
  }

  const renderRow = (e: PickerEntry, index: number) => (
    <ModelRow
      key={entryKey(e)}
      row={e}
      index={index}
      active={index === active}
      selected={props.isSelected(e)}
      favorite={props.isFavorite(e)}
      shortcut={props.shortcutOf(e)}
      tag={props.tagged ? e.harness : undefined}
      disabled={props.disabledReason?.(e)}
      onHover={() => setActive(index)}
      onPick={() => pick(e)}
      onToggleFavorite={() => props.onToggleFavorite(e)}
    />
  );

  const nFav = results.favorites.length;
  return (
    <div className={`model-picker ${props.variant}`} onKeyDown={onKeyDown}>
      <input
        ref={props.searchRef}
        className="model-picker-search"
        placeholder={props.placeholder}
        value={query}
        autoFocus={props.variant === "popover"}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
      />
      <div className="model-picker-list" ref={listRef} role="listbox">
        {nFav > 0 && results.others.length + results.legacy.length > 0 && (
          <div className="model-picker-group">Favorites</div>
        )}
        {results.favorites.map((e, i) => renderRow(e, i))}
        {results.others.length > 0 && (
          <div className="model-picker-group">{searching ? "Results" : props.othersLabel}</div>
        )}
        {results.others.map((e, i) => renderRow(e, nFav + i))}
        {results.legacy.length > 0 && (
          <button
            className="model-picker-group model-legacy-toggle"
            aria-expanded={showLegacy}
            disabled={searching}
            tabIndex={-1}
            // Keep focus (and keyboard nav) in the search box.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setLegacyOpen((o) => !o)}
          >
            <span className={`model-legacy-chevron${showLegacy ? " open" : ""}`} aria-hidden="true">
              <IconChevronRight size={10} />
            </span>
            <span>Legacy models</span>
            <span className="model-legacy-count">{results.legacy.length}</span>
          </button>
        )}
        {showLegacy && results.legacy.map((e, i) => renderRow(e, nFav + results.others.length + i))}
        {rows.length === 0 && (
          <div className="model-picker-empty">
            {query.trim() ? `No models match "${query.trim()}"` : props.emptyText}
          </div>
        )}
      </div>
      {props.footer}
    </div>
  );
}

/** Rows from one harness's favorites and catalog. */
export function harnessLists(
  harness: AgentHarness,
  query: string,
  favorites: PickerRow["option"][],
  catalog: Parameters<typeof searchModels>[2],
): PickerLists {
  const r = searchModels(query, favorites, catalog);
  const tag = (rows: PickerRow[]) => rows.map((row) => ({ ...row, harness }));
  return { favorites: tag(r.favorites), others: tag(r.others), legacy: tag(r.legacy) };
}

/** The Models list in Settings: the active harness's models, bound to the
 *  model store. */
export function StoreModelPicker() {
  const harness = useModels((s) => s.harness);
  const selectedId = useModels((s) => s.selectedModel.id);
  const favorites = useModels((s) => s.favoriteModels);
  const catalog = useModels((s) => s.catalog);
  const fetchedAt = useModels((s) => s.catalogFetchedAt);
  const loading = useModels((s) => s.catalogLoading);
  const loadCatalog = useModels((s) => s.loadCatalog);
  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);
  const search = useMemo(
    () => (q: string) => harnessLists(harness, q, favorites, catalog),
    [harness, favorites, catalog],
  );
  const missing = catalog.length === 0 && !loading;
  return (
    <ModelPicker
      variant="inline"
      placeholder='Search models… (try "vision")'
      search={search}
      othersLabel="All models · newest first"
      isSelected={(e) => e.option.id === selectedId}
      isFavorite={(e) => favorites.some((f) => f.id === e.option.id)}
      shortcutOf={(e) => favorites.findIndex((f) => f.id === e.option.id) + 1}
      onPick={(e) => useModels.getState().select(e.option)}
      onToggleFavorite={(e) => useModels.getState().toggleFavorite(e.option)}
      onKeyDown={(e) => {
        const fav = e.ctrlKey && /^[1-9]$/.test(e.key) ? favorites[Number(e.key) - 1] : undefined;
        if (fav) {
          e.preventDefault();
          useModels.getState().select(fav);
        }
      }}
      emptyText={loading ? "Loading models…" : "No models yet."}
      footer={
        <div className="model-picker-footer">
          <span>
            {missing
              ? "Couldn't reach OpenRouter — only favorites are listed."
              : loading
                ? "Refreshing…"
                : `${catalog.length} models · updated ${new Date(fetchedAt).toLocaleString()}`}
          </span>
          <button className="model-picker-refresh" disabled={loading} onClick={() => void loadCatalog(true)}>
            {missing ? "Retry" : "Refresh"}
          </button>
        </div>
      }
    />
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { IconChevronRight } from "../ui/icons";
import {
  formatPrice,
  formatTokens,
  isNewModel,
  labelFor,
  reasoningSummary,
  reasoningSupport,
  searchModels,
  supportsImages,
  vendorOf,
  type ModelOption,
  type PickerRow,
} from "./models";
import { useModels } from "./modelStore";

interface Props {
  /** "popover" (composer chip) autofocuses the search box and closes after a
   *  pick; "inline" (Models modal) stays open. */
  variant: "popover" | "inline";
  onClose?(): void;
}

/** Picture icon marking models that accept images. */
function VisionBadge() {
  return (
    <span className="model-badge vision" title="Accepts images" aria-label="Accepts images">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
        <circle cx="5.5" cy="6.5" r="1.25" />
        <path d="M2 12l4-4 3 3 2-2 3.5 3.5" />
      </svg>
    </span>
  );
}

/** Searchable list of every tool-capable OpenRouter model, favorites pinned on
 *  top. Keyboard: arrows move, Enter picks, Ctrl+1–9 picks a favorite, Escape
 *  closes. Shared by the composer's model chip and the Models modal. */
export function ModelPicker({ variant, onClose }: Props) {
  const selectedId = useModels((s) => s.selectedModel.id);
  const favorites = useModels((s) => s.favoriteModels);
  const catalog = useModels((s) => s.catalog);
  const catalogFetchedAt = useModels((s) => s.catalogFetchedAt);
  const catalogLoading = useModels((s) => s.catalogLoading);
  const loadCatalog = useModels((s) => s.loadCatalog);
  const toggleFavorite = useModels((s) => s.toggleFavorite);
  const harness = useModels((s) => s.harness);
  const source =
    harness === "claude" ? "Claude Code" : harness === "codex" ? "Codex" : harness === "antigravity" ? "Antigravity" : "OpenRouter";

  const [query, setQuery] = useState("");
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(
    () => searchModels(query, favorites, catalog),
    [query, favorites, catalog],
  );
  // Legacy models stay folded away unless opened, or a search matches them.
  const searching = query.trim() !== "";
  const showLegacy = results.legacy.length > 0 && (legacyOpen || searching);
  const rows = useMemo(
    () => [...results.favorites, ...results.others, ...(showLegacy ? results.legacy : [])],
    [results, showLegacy],
  );
  const favoriteIds = useMemo(() => new Set(favorites.map((f) => f.id)), [favorites]);

  // Refresh a stale catalog whenever the picker opens (main serves it from
  // cache while it's fresh, so this is cheap).
  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    setActive((i) => Math.min(i, Math.max(0, rows.length - 1)));
  }, [rows.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function pick(option: ModelOption) {
    useModels.getState().select(option);
    onClose?.();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape" && onClose) {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (rows.length ? (i + 1) % rows.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = rows[active];
      if (row) pick(row.option);
    } else if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
      const fav = favorites[Number(e.key) - 1];
      if (fav) {
        e.preventDefault();
        pick(fav);
      }
    }
  }

  const shortcutById = useMemo(
    () => new Map(favorites.map((f, i) => [f.id, i + 1])),
    [favorites],
  );

  function renderRow(row: PickerRow, index: number) {
    const { option, info } = row;
    const favorite = favoriteIds.has(option.id);
    const shortcut = shortcutById.get(option.id) ?? 0;
    const meta = [vendorOf(option.id)];
    if (info?.contextLength) meta.push(`${formatTokens(info.contextLength)} ctx`);
    if (info?.inputPrice != null && info.outputPrice != null) {
      meta.push(`${formatPrice(info.inputPrice)} / ${formatPrice(info.outputPrice)}`);
    }
    const reasoning = reasoningSummary(reasoningSupport(option, info));
    if (reasoning) meta.push(reasoning);
    return (
      <div
        key={option.id}
        data-index={index}
        role="option"
        aria-selected={option.id === selectedId}
        className={`model-row${index === active ? " active" : ""}${
          option.id === selectedId ? " selected" : ""
        }`}
        onMouseMove={() => {
          if (active !== index) setActive(index);
        }}
        // Keep focus in the search box: a focused star button would be blurred
        // when starring moves its row into Favorites, killing keyboard nav.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => pick(option)}
        title={option.id}
      >
        <div className="model-row-main">
          <div className="model-row-name">
            {labelFor(option, info)}
            {supportsImages(option, info) && <VisionBadge />}
            {info && isNewModel(info) && <span className="model-badge">New</span>}
          </div>
          <div className="model-row-meta">{meta.join(" · ")}</div>
        </div>
        {shortcut > 0 && shortcut <= 9 && <span className="kbd">Ctrl+{shortcut}</span>}
        <button
          className={`model-star${favorite ? " on" : ""}`}
          title={favorite ? "Remove from favorites" : "Add to favorites"}
          aria-label={favorite ? "Remove from favorites" : "Add to favorites"}
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite(option);
          }}
        >
          {favorite ? "★" : "☆"}
        </button>
      </div>
    );
  }

  const catalogMissing = catalog.length === 0 && !catalogLoading;

  return (
    <div className={`model-picker ${variant}`} onKeyDown={onKeyDown}>
      <input
        className="model-picker-search"
        placeholder='Search models… (try "vision")'
        value={query}
        autoFocus={variant === "popover"}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
      />
      <div className="model-picker-list" ref={listRef} role="listbox">
        {results.favorites.length > 0 && (
          <div className="model-picker-group">Favorites</div>
        )}
        {results.favorites.map((row, i) => renderRow(row, i))}
        {results.others.length > 0 && (
          <div className="model-picker-group">
            {searching ? "Results" : harness !== "pi" ? "Latest models" : "All models · newest first"}
          </div>
        )}
        {results.others.map((row, i) => renderRow(row, results.favorites.length + i))}
        {results.legacy.length > 0 && (
          <button
            className="model-picker-group model-legacy-toggle"
            aria-expanded={showLegacy}
            disabled={searching}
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
        {showLegacy &&
          results.legacy.map((row, i) =>
            renderRow(row, results.favorites.length + results.others.length + i),
          )}
        {rows.length === 0 && (
          <div className="model-picker-empty">
            {catalogLoading
              ? `Loading models from ${source}…`
              : query.trim()
                ? `No models match "${query.trim()}"`
                : "No models yet."}
          </div>
        )}
      </div>
      {(catalogMissing || variant === "inline") && (
        <div className="model-picker-footer">
          <span>
            {catalogMissing
              ? `Couldn't reach ${source} — only favorites are listed.`
              : catalogLoading
                ? "Refreshing…"
                : `${catalog.length} models · updated ${new Date(catalogFetchedAt).toLocaleString()}`}
          </span>
          <button
            className="model-picker-refresh"
            disabled={catalogLoading}
            onClick={() => void loadCatalog(true)}
          >
            {catalogMissing ? "Retry" : "Refresh"}
          </button>
        </div>
      )}
    </div>
  );
}

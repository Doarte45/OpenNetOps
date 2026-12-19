// The composer's single agent chip and its popover: a rail of tabs (combined
// Favorites, then one per harness), the tab's searchable model list, and the
// selected model's reasoning levels.

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { DESKTOP_ONLY, has } from "../lib/features";
import { openSettings } from "../lib/settingsDialog";
import { AGENT_HARNESSES, type AgentHarness } from "../types/harness";
import { IconChevronDown } from "../ui/icons";
import { LEVEL_LABEL } from "./chatCommands";
import { useCliStatus } from "./cliStatusStore";
import { cliName } from "./HarnessControls";
import { HARNESSES } from "./harnessRegistry";
import { HarnessMark } from "./HarnessMark";
import { loadHarnessCatalog, pickHarnessModel, toggleHarnessFavorite, useHarnessModels } from "./harnessModels";
import { entryKey, harnessLists, ModelPicker, type PickerEntry, type PickerLists } from "./ModelPicker";
import { shortModelName, type ReasoningSupport, type ThinkingLevel } from "./models";

type Tab = "favorites" | AgentHarness;

export interface AgentPickerProps {
  /** The active thread's harness. */
  harness: AgentHarness;
  /** The thread has messages (or is running): its harness is fixed. */
  locked: boolean;
  modelName: string;
  modelId: string;
  reasoning: ReasoningSupport;
  /** The level the next turn sends (the preference clamped to the model). */
  level: ThinkingLevel;
  onPickReasoning(level: ThinkingLevel): void;
}

/** The chip: `Model · Level`, opening the popover. */
export function AgentChip(props: AgentPickerProps & { open: boolean; onToggle(): void }) {
  const short = shortModelName(props.modelName);
  const reasons = props.reasoning.levels.length > 0;
  const level = LEVEL_LABEL[props.level];
  return (
    <button
      className={`composer-chip agent-chip ${props.harness}${props.open ? " open" : ""}`}
      onClick={props.onToggle}
      disabled={!has("harnesses")}
      title={!has("harnesses") ? `Claude Code, Codex, Antigravity and OpenRouter models: ${DESKTOP_ONLY.toLowerCase()}` : `${HARNESSES[props.harness].label} · ${props.modelName}${reasons ? ` · ${level} reasoning` : ""} — change (/model)`}
    >
      <span className="composer-chip-label">{reasons ? `${short} · ${level}` : short}</span>
      <IconChevronDown size={11} />
    </button>
  );
}

/** Fixed position just above `anchor`'s composer box, right-aligned to it.
 *  The chat column clips overflow, so the popover is portalled to <body> and
 *  may grow left over the canvas. */
function useAnchoredStyle(anchor: RefObject<HTMLElement | null>): CSSProperties {
  // Placed on the first render: a hidden popover would lose the search box's
  // autofocus. The chip bar (the anchor) is mounted before the popover.
  const place = (): CSSProperties => {
    const el = anchor.current?.closest(".composer-box") ?? anchor.current;
    if (!el) return {};
    const r = el.getBoundingClientRect();
    return { right: window.innerWidth - r.right, bottom: window.innerHeight - r.top + 6, width: Math.min(640, r.right - 12) };
  };
  const [style, setStyle] = useState(place);
  useEffect(() => {
    const onResize = () => setStyle(place());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `place` only reads the ref
  }, [anchor]);
  return style;
}

export function AgentPopover(
  props: AgentPickerProps & {
    onClose(): void;
    anchor: RefObject<HTMLElement | null>;
    /** Tab to open on instead of the default (after a harness switch). */
    initialTab: AgentHarness | null;
  },
) {
  const { harness, locked } = props;
  const style = useAnchoredStyle(props.anchor);
  const [chosenTab, setChosenTab] = useState<Tab | null>(props.initialTab);
  const searchRef = useRef<HTMLInputElement>(null);
  const reasoningRef = useRef<HTMLDivElement>(null);
  const cli = useCliStatus((s) => s.status);
  const checking = useCliStatus((s) => s.checking);

  const modelsOf = useHarnessModels(true, chosenTab && chosenTab !== "favorites" ? chosenTab : null);

  // Every harness's favorites in one list; Ctrl+1–9 numbers it.
  const combined: PickerEntry[] = AGENT_HARNESSES.flatMap((h) => {
    const { favorites, catalog } = modelsOf(h);
    return harnessLists(h, "", favorites, catalog).favorites;
  });
  const tab: Tab = chosenTab ?? (combined.length > 0 ? "favorites" : harness);
  const shortcuts = new Map(combined.map((e, i) => [entryKey(e), i + 1]));

  const blockedReason = (h: AgentHarness) =>
    locked && h !== harness
      ? `This thread runs on ${HARNESSES[harness].label}. Start a new thread to use another harness.`
      : undefined;
  const cliProblem = (h: AgentHarness) => (h === "pi" ? null : cli[h] && cli[h].state !== "ok" ? cli[h] : null);
  const tabs: Tab[] = ["favorites", ...AGENT_HARNESSES.filter((h) => !blockedReason(h))];

  const source = tab === "favorites" ? null : modelsOf(tab);
  // Rebuilt each render: the parent only re-renders when model data changes.
  const search = (q: string): PickerLists => {
    if (tab !== "favorites") return harnessLists(tab, q, source!.favorites, source!.catalog);
    const favorites = AGENT_HARNESSES.flatMap((h) => {
      const m = modelsOf(h);
      return harnessLists(h, q, m.favorites, m.catalog).favorites;
    });
    return { favorites, others: [], legacy: [] };
  };

  function pick(e: PickerEntry) {
    void pickHarnessModel(e.harness, e.option);
  }

  /** Keys shared by the list and the reasoning column. */
  function onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      props.onClose();
    } else if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const fav = combined[Number(e.key) - 1];
      if (fav && !blockedReason(fav.harness)) pick(fav);
    } else if (e.ctrlKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const i = tabs.indexOf(tab);
      const next = tabs[(i + (e.key === "ArrowDown" ? 1 : tabs.length - 1)) % tabs.length];
      setChosenTab(next);
      searchRef.current?.focus();
    } else if (e.key === "Tab" && e.target === searchRef.current) {
      e.preventDefault();
      const buttons = reasoningRef.current?.querySelectorAll<HTMLButtonElement>("button");
      const selected = reasoningRef.current?.querySelector<HTMLButtonElement>("button.selected");
      (selected ?? buttons?.[0])?.focus();
    }
  }

  function onReasoningKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    onKeyDown(e);
    if (e.defaultPrevented) return;
    const buttons = [...(reasoningRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = buttons.length;
      buttons[(i + (e.key === "ArrowDown" ? 1 : n - 1)) % n]?.focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
      searchRef.current?.focus();
    }
  }

  const problemOn = tab !== "favorites" && tab !== "pi" && cliProblem(tab) ? tab : null;
  const label = tab === "favorites" ? "" : HARNESSES[tab].label;
  const catalogMissing = source && source.catalog.length === 0 && !source.loading;

  return createPortal(
    <div className="composer-popover agent-picker" style={style}>
      <div className="agent-picker-body">
      <div className="agent-rail" role="tablist" aria-orientation="vertical">
        {(["favorites", ...AGENT_HARNESSES] as Tab[]).map((t) => {
          const blocked = t !== "favorites" && blockedReason(t);
          const name = t === "favorites" ? "Favorites" : HARNESSES[t].label;
          return (
            <button
              key={t}
              role="tab"
              aria-selected={t === tab}
              className={`agent-rail-tab${t === tab ? " selected" : ""}`}
              disabled={!!blocked}
              title={blocked || (t !== "favorites" && cliProblem(t) ? `${name} — not found` : name)}
              aria-label={name}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setChosenTab(t);
                searchRef.current?.focus();
              }}
            >
              {t === "favorites" ? <span className="agent-rail-star">★</span> : <HarnessMark harness={t} labelled={false} />}
              {t !== "favorites" && cliProblem(t) && <span className="agent-rail-dot" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      <div className="agent-models">
        {problemOn ? (
          <div className="agent-cli-problem" role="alert">
            <p>
              {cli[problemOn]?.state === "missing"
                ? `${cliName(problemOn)} isn't installed, or OpenNetOps couldn't find it.`
                : `${cliName(problemOn)} didn't run.`}
            </p>
            <div className="cli-banner-actions">
              <button
                className="cli-banner-btn"
                disabled={checking[problemOn]}
                onClick={() => void useCliStatus.getState().refresh(problemOn)}
              >
                Recheck
              </button>
              <button className="cli-banner-btn" onClick={() => openSettings({ section: "agents", harness: problemOn })}>
                Open in Settings
              </button>
            </div>
          </div>
        ) : (
          <ModelPicker
            key={tab}
            variant="popover"
            searchRef={searchRef}
            placeholder={tab === "favorites" ? "Search favorites…" : `Search ${label} models…`}
            search={search}
            othersLabel={tab === "pi" ? "All models · newest first" : "Latest models"}
            isSelected={(e) => e.harness === harness && e.option.id === props.modelId}
            isFavorite={(e) => modelsOf(e.harness).favorites.some((f) => f.id === e.option.id)}
            shortcutOf={(e) => shortcuts.get(entryKey(e)) ?? 0}
            disabledReason={(e) => blockedReason(e.harness)}
            tagged={tab === "favorites"}
            onPick={pick}
            onToggleFavorite={(e) => toggleHarnessFavorite(e.harness, e.option)}
            onKeyDown={onKeyDown}
            emptyText={
              tab === "favorites"
                ? "No favorites yet. Star a model to pin it here."
                : source?.loading
                  ? `Loading models from ${label}…`
                  : "No models yet."
            }
            footer={
              catalogMissing && (
                <div className="model-picker-footer">
                  <span>Couldn't reach {label} — only favorites are listed.</span>
                  <button className="model-picker-refresh" onClick={() => void loadHarnessCatalog(tab as AgentHarness, true)}>
                    Retry
                  </button>
                </div>
              )
            }
          />
        )}
      </div>
      <div className="agent-reasoning" ref={reasoningRef} role="menu" aria-label="Reasoning" onKeyDown={onReasoningKeyDown}>
        <div className="agent-reasoning-head">
          <span>Reasoning</span>
          <span className="agent-reasoning-model" title={props.modelName}>
            {shortModelName(props.modelName)}
          </span>
        </div>
        {props.reasoning.levels.length === 0 ? (
          <div className="agent-reasoning-empty">This model doesn't support reasoning</div>
        ) : (
          props.reasoning.levels.map((lvl) => (
            <button
              key={lvl}
              className={`chip-menu-item${lvl === props.level ? " selected" : ""}`}
              onClick={() => props.onPickReasoning(lvl)}
              role="menuitemradio"
              aria-checked={lvl === props.level}
            >
              <span>{LEVEL_LABEL[lvl]}</span>
              <span className="chip-menu-hint">
                {lvl === props.reasoning.defaultLevel ? "default " : ""}
                {lvl === props.level ? "✓" : ""}
              </span>
            </button>
          ))
        )}
        {props.reasoning.levels.length > 0 && !props.reasoning.levels.includes("off") && (
          <div className="chip-menu-note">This model always reasons.</div>
        )}
      </div>
      </div>
    </div>,
    document.body,
  );
}

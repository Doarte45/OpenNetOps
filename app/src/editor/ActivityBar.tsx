import type { ReactNode } from "react";
import { MOD } from "./shortcuts";

// VS Code-style left edge: a thin bar of view icons and one side panel that
// switches between them. Clicking the active icon collapses the panel, so a
// small screen can give nearly all its width to the canvas.

export type SideView = "threads" | "devices" | "state" | "issues" | "operations";

export const SIDE_VIEWS: SideView[] = ["threads", "devices", "state", "issues", "operations"];

export const SIDE_VIEW_LABELS: Record<SideView, string> = {
  threads: "Threads",
  devices: "Devices",
  state: "State",
  issues: "Issues",
  operations: "Operations",
};

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const ICON: Record<SideView, ReactNode> = {
  // speech bubbles
  threads: (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path {...stroke} d="M3.5 4.5h9a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5V12.5H3.5A1.5 1.5 0 0 1 2 11V6a1.5 1.5 0 0 1 1.5-1.5z" />
      <path {...stroke} d="M14 8h2.5A1.5 1.5 0 0 1 18 9.5v4a1.5 1.5 0 0 1-1.5 1.5H16v2l-2.5-2H11" />
    </svg>
  ),
  // router: circle with four arrows
  devices: (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle {...stroke} cx="10" cy="10" r="7.5" />
      <path {...stroke} d="M10 5.5v9M5.5 10h9M8.5 7 10 5.5 11.5 7M8.5 13l1.5 1.5 1.5-1.5M7 8.5 5.5 10 7 11.5M13 8.5l1.5 1.5-1.5 1.5" />
    </svg>
  ),
  // pulse line: live network state
  state: (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path {...stroke} d="M2 10.5h3.5l2-5 3.5 9 2-4.5H18" />
    </svg>
  ),
  // warning triangle
  issues: (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path {...stroke} d="M10 3 18 16.5H2z" />
      <path {...stroke} d="M10 8v4M10 14.2v.1" />
    </svg>
  ),
  // clock with history arrow
  operations: (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path {...stroke} d="M3.2 8.5A7 7 0 1 1 3 11.5" />
      <path {...stroke} d="M2.5 5v3.5H6M10 6.5V10l2.5 1.5" />
    </svg>
  ),
};

interface Props {
  active: SideView;
  panelOpen: boolean;
  /** Per-view badge counts; 0 or missing shows nothing. */
  badges: Partial<Record<SideView, { count: number; tone: "warn" | "err" | "accent" }>>;
  onSelect(view: SideView): void;
}

export function ActivityBar({ active, panelOpen, badges, onSelect }: Props) {
  return (
    <nav className="activity-bar" aria-label="Side views">
      {SIDE_VIEWS.map((view) => {
        const selected = panelOpen && view === active;
        const badge = badges[view];
        return (
          <button
            key={view}
            className={`activity-item${selected ? " active" : ""}`}
            onClick={() => onSelect(view)}
            title={`${SIDE_VIEW_LABELS[view]}${selected ? ` — click to hide (${MOD}+B)` : ""}`}
            aria-label={SIDE_VIEW_LABELS[view]}
            aria-pressed={selected}
          >
            {ICON[view]}
            {badge && badge.count > 0 && (
              // Keyed by count so it pops again when the number changes.
              <span key={badge.count} className={`activity-badge ${badge.tone}`}>
                {badge.count > 99 ? "99+" : badge.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

/** Title row shared by every side-panel view: label and optional actions.
 *  Hiding the panel lives in the title bar (and Ctrl+B). */
export function PanelHeader({
  view,
  actions,
}: {
  view: SideView;
  actions?: ReactNode;
  /** Kept for call-site compatibility; the title bar owns hiding the panel. */
  onCollapse?(): void;
}) {
  return (
    <div className="side-panel-header">
      <span className="side-panel-title">{SIDE_VIEW_LABELS[view]}</span>
      {actions}
    </div>
  );
}

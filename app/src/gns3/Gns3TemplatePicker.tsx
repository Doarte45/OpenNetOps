/**
 * Popover shown where a device is dropped on a GNS3-linked canvas: pick the
 * GNS3 template the new node is created from. Templates that fit the dragged
 * symbol come first; the last choice for that symbol is preselected, so a
 * repeat drop is one Enter.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { Gns3Template } from "../lib/sidecar";
import { getGns3Templates } from "./gns3Sync";
import { vendorLabel } from "../editor/Inspector";

const LAST_KEY = "gns3.lastTemplateByKind";

function loadLast(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function rememberLast(kind: string, templateId: string): void {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ ...loadLast(), [kind]: templateId }));
  } catch {
    /* best effort */
  }
}

/** Whether a template suits a canvas symbol kind. */
export function templateFitsKind(t: Gns3Template, kind: string): boolean {
  const type = t.template_type ?? "";
  switch (kind) {
    case "router":
      return t.category === "router";
    case "switch":
    case "multilayer_switch":
      return t.category === "switch";
    case "firewall":
    case "asa":
      return t.category === "firewall" || t.kind === "firewall" || t.kind === "asa";
    case "computer":
    case "server":
      // GNS3 files Cloud and NAT under "guest" too.
      return t.category === "guest" && type !== "cloud" && type !== "nat";
    case "cloud":
      return type === "cloud";
    case "nat":
      return type === "nat";
    case "hub":
      return type === "ethernet_hub";
    default:
      return false;
  }
}

/** Templates for a symbol kind, best first: ones whose own kind matches the
 *  symbol exactly (VPCS for a VPCS, not Alpine), then the other fits, then
 *  (with `all`) everything else. */
export function templatesForKind(list: Gns3Template[], kind: string, all = false): Gns3Template[] {
  const fitting = list.filter((t) => templateFitsKind(t, kind));
  const ranked = [...fitting.filter((t) => t.kind === kind), ...fitting.filter((t) => t.kind !== kind)];
  return all ? [...ranked, ...list.filter((t) => !templateFitsKind(t, kind))] : ranked;
}

export function Gns3TemplatePicker({
  kind,
  kindLabel,
  x,
  y,
  onPick,
  onCancel,
}: {
  kind: string;
  kindLabel: string;
  /** Viewport position of the drop. */
  x: number;
  y: number;
  onPick(t: Gns3Template): void;
  onCancel(): void;
}) {
  const [templates, setTemplates] = useState<Gns3Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    getGns3Templates()
      .then((list) => {
        if (cancelled) return;
        setTemplates(list);
        const fitting = templatesForKind(list, kind);
        const last = loadLast()[kind];
        const pre = list.find((t) => t.template_id === last) ?? fitting[0] ?? null;
        setActive(pre?.template_id ?? null);
        if (fitting.length === 0) setShowAll(true);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [kind]);

  const shown = useMemo(
    () => (templates ? templatesForKind(templates, kind, showAll) : []),
    [templates, kind, showAll],
  );

  function pick(t: Gns3Template) {
    rememberLast(kind, t.template_id);
    onPick(t);
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }
      if (!shown.length) return;
      const idx = Math.max(0, shown.findIndex((t) => t.template_id === active));
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = (idx + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
        setActive(shown[next].template_id);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const t = shown.find((s) => s.template_id === active) ?? shown[0];
        if (t) pick(t);
      }
    }
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onCancel();
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  });

  // Keep the popover on screen.
  const left = Math.min(x, window.innerWidth - 300);
  const top = Math.min(y, window.innerHeight - 340);

  return (
    <div
      ref={ref}
      className="gns3-template-picker"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      role="dialog"
      aria-label="Choose a GNS3 template"
    >
      <div className="gns3-template-head">New {kindLabel.toLowerCase()} in GNS3 — template</div>
      {error && <div className="gns3-template-error">{error}</div>}
      {!templates && !error && <div className="gns3-template-empty">Loading templates…</div>}
      {templates && shown.length === 0 && (
        <div className="gns3-template-empty">No templates fit a {kindLabel.toLowerCase()}.</div>
      )}
      <div className="gns3-template-list" role="listbox">
        {shown.map((t) => (
          <button
            key={t.template_id}
            role="option"
            aria-selected={t.template_id === active}
            className={`gns3-template${t.template_id === active ? " active" : ""}${
              templateFitsKind(t, kind) ? "" : " other"
            }`}
            onMouseEnter={() => setActive(t.template_id)}
            onClick={() => pick(t)}
          >
            <span className="gns3-template-name">{t.name}</span>
            <span className="gns3-template-os">
              {t.vendor ? vendorLabel(t.vendor) : t.builtin ? "built-in" : "OS unknown"}
            </span>
          </button>
        ))}
      </div>
      {templates && !showAll && templates.length > shown.length && (
        <button className="link-button gns3-template-more" onClick={() => setShowAll(true)}>
          Show all {templates.length} templates
        </button>
      )}
      <div className="gns3-template-foot">Enter to add · Esc to cancel</div>
    </div>
  );
}

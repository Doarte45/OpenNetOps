/**
 * Per-GNS3-template choices the user made on an imported node — the OS
 * (when the importer couldn't recognise it or got it wrong) and the
 * credential — keyed by GNS3 template_id. Applied on every later import and
 * to the other nodes of the same template, so the user answers once per
 * template rather than once per node or per project.
 */

import type { OnopsNode } from "../editor/topologyStore";

const KEY = "gns3.templateDefaults";

export interface TemplateDefault {
  vendor?: string;
  credential_ref?: string;
}

export function loadTemplateDefaults(): Record<string, TemplateDefault> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, TemplateDefault> = {};
    for (const [tid, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const d = v as Record<string, unknown>;
      const entry: TemplateDefault = {};
      if (typeof d.vendor === "string" && d.vendor) entry.vendor = d.vendor;
      if (typeof d.credential_ref === "string" && d.credential_ref) {
        entry.credential_ref = d.credential_ref;
      }
      out[tid] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberTemplateDefault(templateId: string, patch: TemplateDefault): void {
  try {
    const all = loadTemplateDefaults();
    const next = { ...(all[templateId] ?? {}), ...patch };
    for (const k of Object.keys(next) as (keyof TemplateDefault)[]) {
      if (!next[k]) delete next[k];
    }
    all[templateId] = next;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* best effort */
  }
}

/** The vendor part, in the shape the sidecar's /gns3/import expects. */
export function vendorOverrides(defaults: Record<string, TemplateDefault>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [tid, d] of Object.entries(defaults)) if (d.vendor) out[tid] = d.vendor;
  return out;
}

/** Fill remembered credentials into a freshly imported document (in place).
 *  Only nodes with no credential yet are touched. */
export function applyCredentialDefaults(
  doc: unknown,
  defaults: Record<string, TemplateDefault>,
): void {
  const nodes = (doc as { topology?: { nodes?: OnopsNode[] } })?.topology?.nodes ?? [];
  for (const n of nodes) {
    const tid = n.gns3?.template_id;
    const ref = tid ? defaults[tid]?.credential_ref : undefined;
    if (ref && n.netops && !n.netops.credential_ref) n.netops.credential_ref = ref;
  }
}

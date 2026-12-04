/**
 * Pushes canvas edits on a GNS3-linked topology to the GNS3 project.
 *
 * Rather than hooking every editor action, this keeps a "shadow": what the
 * canvas and GNS3 last agreed on, keyed by canvas node/link id. Whenever the
 * canvas changes it diffs against the shadow and makes GNS3 match:
 *
 *   - shadow link gone or rewired on the canvas  -> delete the GNS3 link
 *   - shadow node gone from the canvas           -> delete the GNS3 node
 *   - GNS3-managed canvas node not in the shadow -> create it from its template
 *   - name/position differs from the shadow      -> update the GNS3 node
 *   - canvas link between GNS3 nodes, not shadow -> create the GNS3 link
 *
 * Every path that changes the canvas (drag, inspector, paste, undo/redo, the
 * agent) goes through the same diff, so undoing an add deletes the node in
 * GNS3 and undoing a delete recreates it (blank: its disk is gone).
 *
 * Failures don't roll anything back: whatever succeeded stays, and each
 * failure is reported once (until the item changes again) in the canvas
 * banner and to the agent via flushGns3().
 *
 * "Refresh from GNS3" goes the other way: it reads the project and merges it
 * into the canvas, keeping canvas ids and per-device settings.
 */

import { create } from "zustand";
import { runPool } from "../lib/asyncPool";
import {
  parseDocument,
  setGns3BaselineProvider,
  useTopology,
  type Gns3NodeMeta,
  type Gns3Port,
  type NetopsConfig,
  type OnopsLink,
  type OnopsNode,
} from "../editor/topologyStore";
import { DEVICE_BOX } from "../editor/symbols";
import { SidecarError, type Gns3Template } from "../lib/sidecar";
import { useGns3 } from "./gns3Store";
import {
  applyCredentialDefaults,
  loadTemplateDefaults,
  vendorOverrides,
} from "./templateDefaults";
import { confirmDialog } from "../ui/notify";

// ---- UI state ---------------------------------------------------------------

export interface SyncIssue {
  id: number;
  message: string;
}

interface SyncUiState {
  /** Pushing changes or refreshing right now. */
  busy: boolean;
  issues: SyncIssue[];
  dismiss(id: number): void;
  dismissAll(): void;
}

export const useGns3SyncUi = create<SyncUiState>((set) => ({
  busy: false,
  issues: [],
  dismiss(id) {
    set((s) => ({ issues: s.issues.filter((i) => i.id !== id) }));
  },
  dismissAll() {
    set({ issues: [] });
  },
}));

let issueSeq = 0;
const MAX_ISSUES = 6;
/** Collectors for flushGns3() callers waiting on a run's messages. */
const collectors = new Set<string[]>();

function report(message: string): void {
  for (const c of collectors) c.push(message);
  issueSeq += 1;
  const issue = { id: issueSeq, message };
  useGns3SyncUi.setState((s) => ({ issues: [...s.issues, issue].slice(-MAX_ISSUES) }));
}

/** Show a GNS3-related problem in the canvas banner. */
export const reportGns3Issue = report;

function errText(e: unknown): string {
  if (e instanceof SidecarError) return e.detail;
  return e instanceof Error ? e.message : String(e);
}

// ---- helpers shared with the editor and the agent ---------------------------

/** Built-in GNS3 node types with no CLI (mirrors UNMANAGED_NODE_TYPES in
 *  backend gns3.py). */
const UNMANAGED_TYPES = new Set([
  "ethernet_switch",
  "ethernet_hub",
  "frame_relay_switch",
  "atm_switch",
  "cloud",
  "nat",
]);

/** A canvas node that lives (or should live) in the GNS3 project. */
export function isGns3Managed(n: OnopsNode): boolean {
  return !n.shape && !!n.gns3 && (!!n.gns3.node_id || !!n.gns3.template_id);
}

/** GNS3 scene position for a canvas node: GNS3 places the top-left of the
 *  node's symbol; the canvas centres a 64px box on it (see backend). */
export function gns3Position(n: OnopsNode): { x: number; y: number } {
  const w = n.gns3?.width ?? DEVICE_BOX;
  const h = n.gns3?.height ?? DEVICE_BOX;
  return {
    x: Math.round(n.x + DEVICE_BOX / 2 - w / 2),
    y: Math.round(n.y + DEVICE_BOX / 2 - h / 2),
  };
}

function usedInterfaces(nodeId: string, links: OnopsLink[], exceptLinkId?: string): string[] {
  const out: string[] = [];
  for (const l of links) {
    if (l.id === exceptLinkId) continue;
    if (l.source === nodeId && l.source_interface) out.push(l.source_interface);
    if (l.target === nodeId && l.target_interface) out.push(l.target_interface);
  }
  return out;
}

/** How a new link end on `node` should be named on a GNS3-linked canvas.
 *  - `null`: not a GNS3 node with a known port list; use the usual naming.
 *  - `{ name }`: the first free GNS3 port (name undefined while the node is
 *    still being created; the sync picks a port then).
 *  - `{ error }`: the node is out of ports. */
export function gns3InterfaceFor(
  node: OnopsNode,
  links: OnopsLink[],
): { name?: string; error?: string } | null {
  if (!isGns3Managed(node)) return null;
  const ports = node.gns3?.ports;
  if (!ports || ports.length === 0) {
    // Not created yet (or an old import without port data): let the sync
    // choose once it knows the ports.
    return node.gns3?.node_id ? null : {};
  }
  const used = new Set(usedInterfaces(node.id, links));
  const free = ports.find((p) => !used.has(p.name));
  if (!free) return { error: portsFullMessage(node, ports.length) };
  return { name: free.name };
}

/** The ports of a GNS3 node that no other canvas link uses. */
export function freeGns3Ports(node: OnopsNode, links: OnopsLink[], exceptLinkId?: string): Gns3Port[] {
  const used = new Set(usedInterfaces(node.id, links, exceptLinkId));
  return (node.gns3?.ports ?? []).filter((p) => !used.has(p.name));
}

export function portsFullMessage(node: OnopsNode, count: number): string {
  return `${node.name} has no free interfaces — all ${count} of its GNS3 ports are in use.`;
}

/** Ask before deleting nodes that exist in GNS3 (their disks go with them).
 *  Resolves true when there's nothing to ask about or the user agreed. */
export async function confirmGns3Removal(nodeIds: string[]): Promise<boolean> {
  const s = useTopology.getState();
  if (!s.gns3Link) return true;
  const ids = new Set(nodeIds);
  const names = s.nodes
    .filter((n) => ids.has(n.id) && !n.shape && n.gns3?.node_id)
    .map((n) => n.name);
  if (names.length === 0) return true;
  const list = names.length <= 5 ? names.join(", ") : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`;
  const message = "Their disks are deleted with them. Undo brings them back as blank nodes.";
  return confirmDialog({ title: `Delete ${list} from the GNS3 project too?`, message, confirmLabel: "Delete", danger: true });
}

// ---- templates ----------------------------------------------------------------

let templateCache: { url: string; list: Promise<Gns3Template[]> } | null = null;

/** The connected server's templates (cached per connection). */
export function getGns3Templates(): Promise<Gns3Template[]> {
  const { client, connectedUrl } = useGns3.getState();
  if (!client || !connectedUrl) return Promise.reject(new Error("Not connected to a GNS3 server."));
  if (templateCache?.url !== connectedUrl) {
    const list = client.gns3Templates();
    templateCache = { url: connectedUrl, list };
    list.catch(() => {
      if (templateCache?.list === list) templateCache = null;
    });
  }
  return templateCache.list;
}

/** A canvas node for `template`, waiting to be created in GNS3 by the sync. */
export function nodeFromTemplate(
  template: Gns3Template,
  base: Pick<OnopsNode, "id" | "name" | "kind" | "x" | "y">,
): OnopsNode {
  const projectId = useTopology.getState().gns3Link?.project_id ?? "";
  const defaults = loadTemplateDefaults()[template.template_id] ?? {};
  const managed = !UNMANAGED_TYPES.has(template.template_type ?? "");
  return {
    ...base,
    node_type: template.template_type ?? "qemu",
    ...(managed
      ? {
          netops: {
            vendor: defaults.vendor ?? template.vendor ?? "",
            mgmt_ip: "",
            transport: "console" as const,
            credential_ref: defaults.credential_ref ?? "",
          },
        }
      : {}),
    gns3: {
      project_id: projectId,
      node_id: "",
      template_id: template.template_id,
      template_name: template.name,
      vendor_reason: template.vendor_reason,
    },
  };
}

// ---- shadow -------------------------------------------------------------------

interface ShadowNode {
  gns3Id: string;
  name: string;
  x: number;
  y: number;
  /** What the canvas node's GNS3 data should be (restored if an undo brings
   *  back an older copy of the node). */
  meta: Gns3NodeMeta;
  console?: Pick<NetopsConfig, "console_host" | "console_port">;
}

interface ShadowLink {
  gns3Id: string;
  sig: string;
  a: string;
  b: string;
}

let shadowProject: string | null = null;
const shadowNodes = new Map<string, ShadowNode>();
const shadowLinks = new Map<string, ShadowLink>();
/** op key -> signature of the desired state that failed; not retried until
 *  the item changes. */
const failures = new Map<string, string>();

function linkSig(l: OnopsLink): string {
  return `${l.source}|${l.source_interface ?? ""}|${l.target}|${l.target_interface ?? ""}`;
}

/** Whether the canvas has a baseline to diff against for its GNS3 project. */
export function gns3ShadowReady(): boolean {
  const link = useTopology.getState().gns3Link;
  return !!link && shadowProject === link.project_id;
}

/** Bumped whenever the shadow is reset or replaced, so a sync in flight can
 *  tell its shadow was swapped out under it (a refresh, a re-import). */
let shadowSeq = 0;

export function resetGns3Shadow(): void {
  shadowSeq += 1;
  shadowProject = null;
  shadowNodes.clear();
  shadowLinks.clear();
  failures.clear();
}

/** Take the canvas as it is now as being in step with GNS3 — right after an
 *  import or a refresh, when it was just read from the server. */
export function adoptCanvasAsGns3State(): void {
  resetGns3Shadow();
  const s = useTopology.getState();
  if (!s.gns3Link) return;
  shadowProject = s.gns3Link.project_id;
  for (const n of s.nodes) {
    if (!isGns3Managed(n) || !n.gns3?.node_id) continue;
    const pos = gns3Position(n);
    shadowNodes.set(n.id, {
      gns3Id: n.gns3.node_id,
      name: n.name,
      x: pos.x,
      y: pos.y,
      meta: n.gns3,
      ...(n.netops?.console_port
        ? { console: { console_host: n.netops.console_host, console_port: n.netops.console_port } }
        : {}),
    });
  }
  for (const l of s.links) {
    if (!l.gns3_link_id || !shadowNodes.has(l.source) || !shadowNodes.has(l.target)) continue;
    shadowLinks.set(l.id, { gns3Id: l.gns3_link_id, sig: linkSig(l), a: l.source, b: l.target });
  }
}

// ---- reconcile ----------------------------------------------------------------

function attempt(key: string, sig: string): boolean {
  return failures.get(key) !== sig;
}

function canSync(): boolean {
  const g = useGns3.getState();
  return !!g.client && g.live && gns3ShadowReady();
}

/** Apply what GNS3 reported for a node to the canvas node (history-free). */
function patchCanvasNode(canvasId: string, entry: any, keepVendorFrom?: OnopsNode): void {
  const store = useTopology.getState();
  const cur = store.nodes.find((n) => n.id === canvasId);
  if (!cur) return;
  const fresh = entry.netops as NetopsConfig | undefined;
  const prev = keepVendorFrom?.netops ?? cur.netops;
  const netops: NetopsConfig | undefined = fresh
    ? {
        ...fresh,
        vendor: prev?.vendor || fresh.vendor,
        credential_ref: prev?.credential_ref || fresh.credential_ref || "",
        transport: prev?.transport ?? fresh.transport,
        mgmt_ip: prev?.mgmt_ip ?? "",
        ...(prev?.mgmt_port ? { mgmt_port: prev.mgmt_port } : {}),
        ...(prev?.tags ? { tags: prev.tags } : {}),
      }
    : prev;
  store.updateNode(canvasId, {
    name: entry.name ?? cur.name,
    node_type: entry.node_type ?? cur.node_type,
    gns3: entry.gns3,
    netops,
  });
}

function resolveEnd(
  node: OnopsNode,
  shadow: ShadowNode,
  iface: string | undefined,
  links: OnopsLink[],
  linkId: string,
): { port?: Gns3Port; error?: string } {
  const ports = shadow.meta.ports ?? node.gns3?.ports ?? [];
  if (ports.length === 0) {
    return { error: `${node.name}: GNS3 port list unknown — use Refresh from GNS3.` };
  }
  const used = new Set(usedInterfaces(node.id, links, linkId));
  if (iface) {
    const port = ports.find((p) => p.name === iface);
    if (!port) {
      return {
        error: `${node.name} has no interface ${iface} in GNS3 (it has ${ports.map((p) => p.name).join(", ")}).`,
      };
    }
    return { port };
  }
  const free = ports.find((p) => !used.has(p.name));
  if (!free) return { error: portsFullMessage(node, ports.length) };
  return { port: free };
}

async function reconcileOnce(): Promise<void> {
  if (!canSync()) return;
  const client = useGns3.getState().client!;
  const projectId = shadowProject!;
  const { nodes, links, loadSeq } = useTopology.getState();
  const seq = shadowSeq;
  // Another document was opened, or the shadow was reset/replaced (another
  // project, a refresh, a re-import of the same project) while a GNS3 call
  // was in flight: everything below would mix stale results into the new
  // shadow/canvas, so stop. Checked after every await.
  const stale = () =>
    useTopology.getState().loadSeq !== loadSeq ||
    shadowSeq !== seq ||
    shadowProject !== projectId;
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const linkById = new Map(links.map((l) => [l.id, l]));

  // 1. Links removed or rewired on the canvas (concurrent, bounded).
  const linksToDelete = [...shadowLinks].filter(([cid, sl]) => {
    const l = linkById.get(cid);
    return (!l || linkSig(l) !== sl.sig) && attempt(`link-del:${cid}`, sl.gns3Id);
  });
  await runPool(linksToDelete, 5, async ([cid, sl]) => {
    if (stale()) return;
    const key = `link-del:${cid}`;
    try {
      await client.gns3DeleteLink(projectId, sl.gns3Id);
      if (stale()) return;
      failures.delete(key);
      shadowLinks.delete(cid);
      if (linkById.get(cid)) useTopology.getState().patchLink(cid, { gns3_link_id: undefined });
    } catch (e) {
      if (stale()) return;
      if (e instanceof SidecarError && /\(404\)/.test(e.detail)) { shadowLinks.delete(cid); return; }
      failures.set(key, sl.gns3Id);
      report(`Couldn't remove a link in GNS3: ${errText(e)}`);
    }
  });
  if (stale()) return;

  // 2. Nodes removed from the canvas (GNS3 drops their links itself).
  const nodesToDelete = [...shadowNodes].filter(([cid, sn]) => {
    const n = nodeById.get(cid);
    return (!n || !isGns3Managed(n)) && attempt(`node-del:${cid}`, sn.gns3Id);
  });
  await runPool(nodesToDelete, 5, async ([cid, sn]) => {
    if (stale()) return;
    const key = `node-del:${cid}`;
    try {
      await client.gns3DeleteNode(projectId, sn.gns3Id);
      if (stale()) return;
    } catch (e) {
      if (stale()) return;
      if (!(e instanceof SidecarError && /\(404\)/.test(e.detail))) {
        failures.set(key, sn.gns3Id);
        report(`Couldn't delete ${sn.name} in GNS3: ${errText(e)}`);
        return;
      }
    }
    failures.delete(key);
    shadowNodes.delete(cid);
    for (const [lid, sl] of [...shadowLinks]) {
      if (sl.a === cid || sl.b === cid) shadowLinks.delete(lid);
    }
  });
  if (stale()) return;

  // 3. New nodes (added, pasted, or brought back by undo).
  const overrides = vendorOverrides(loadTemplateDefaults());
  const nodesToCreate: { n: OnopsNode; templateId: string; pos: { x: number; y: number }; key: string; sig: string }[] = [];
  for (const n of nodes) {
    if (!isGns3Managed(n) || shadowNodes.has(n.id)) continue;
    const key = `node-new:${n.id}`;
    const templateId = n.gns3?.template_id;
    if (!templateId) {
      if (attempt(key, "no-template")) { failures.set(key, "no-template"); report(`${n.name} can't be recreated in GNS3: its template is unknown.`); }
      continue;
    }
    const pos = gns3Position(n);
    const sig = `${templateId}|${n.name}`;
    if (attempt(key, sig)) nodesToCreate.push({ n, templateId, pos, key, sig });
  }
  await runPool(nodesToCreate, 1, async ({ n, templateId, pos, key, sig }) => {
    if (stale()) return;
    try {
      const res = await client.gns3CreateNode({ project_id: projectId, template_id: templateId, x: pos.x, y: pos.y, name: n.name, vendor_overrides: overrides });
      if (stale()) return;
      failures.delete(key);
      const entry = res.node;
      shadowNodes.set(n.id, {
        gns3Id: entry.gns3.node_id, name: entry.name, x: pos.x, y: pos.y, meta: entry.gns3,
        ...(entry.netops ? { console: { console_host: entry.netops.console_host, console_port: entry.netops.console_port } } : {}),
      });
      patchCanvasNode(n.id, entry, n);
      if (entry.name !== n.name) report(`GNS3 named the new node ${entry.name} (${n.name} was taken or not allowed).`);
      if (res.warning && entry.name === n.name) report(res.warning);
    } catch (e) {
      if (stale()) return;
      failures.set(key, sig);
      report(`Couldn't create ${n.name} in GNS3: ${errText(e)}`);
    }
  });

  // 4. Renames and moves; restore GNS3 data an undo may have rolled back.
  if (stale()) return;
  {
    const updates: { n: OnopsNode; sn: ShadowNode; body: { name?: string; x?: number; y?: number }; key: string; sig: string }[] = [];
    for (const n of useTopology.getState().nodes) {
      const sn = shadowNodes.get(n.id);
      if (!sn || !isGns3Managed(n)) continue;
      if (n.gns3?.node_id !== sn.gns3Id) {
        useTopology.getState().updateNode(n.id, {
          gns3: { ...sn.meta, status: n.gns3?.status ?? sn.meta.status },
          ...(n.netops && sn.console ? { netops: { ...n.netops, ...sn.console } } : {}),
        });
      }
      const pos = gns3Position({ ...n, gns3: { ...sn.meta } });
      const body: { name?: string; x?: number; y?: number } = {};
      if (n.name !== sn.name) body.name = n.name;
      if (pos.x !== sn.x || pos.y !== sn.y) { body.x = pos.x; body.y = pos.y; }
      if (Object.keys(body).length === 0) continue;
      const key = `node-upd:${n.id}`;
      const sig = JSON.stringify(body);
      if (attempt(key, sig)) updates.push({ n, sn, body, key, sig });
    }
    await runPool(updates, 5, async ({ n, sn, body, key, sig }) => {
      if (stale()) return;
      try {
        const res = await client.gns3UpdateNode({ project_id: projectId, node_id: sn.gns3Id, ...body });
        if (stale()) return;
        failures.delete(key);
        if (body.x !== undefined) { sn.x = body.x; sn.y = body.y!; }
        if (body.name !== undefined) {
          const finalName = res.name ?? body.name;
          sn.name = finalName;
          if (finalName !== body.name) {
            useTopology.getState().updateNode(n.id, { name: finalName });
            report(`GNS3 renamed ${body.name} to ${finalName} (the name is already used there).`);
          }
        }
      } catch (e) {
        if (stale()) return;
        failures.set(key, sig);
        report(`Couldn't update ${n.name} in GNS3: ${errText(e)}`);
      }
    });
  }

  // 5. New links between nodes that exist in GNS3.
  if (stale()) return;
  {
    const st = useTopology.getState();
    const byId = new Map(st.nodes.map((n) => [n.id, n]));
    for (const l of st.links) {
      if (shadowLinks.has(l.id)) continue;
      const a = byId.get(l.source);
      const b = byId.get(l.target);
      if (!a || !b || !isGns3Managed(a) || !isGns3Managed(b)) continue; // canvas-only link
      const sa = shadowNodes.get(a.id);
      const sb = shadowNodes.get(b.id);
      if (!sa || !sb) continue; // an end wasn't created; already reported
      const key = `link-new:${l.id}`;
      const sig = linkSig(l);
      if (!attempt(key, sig)) continue;
      const links = useTopology.getState().links;
      const ra = resolveEnd(a, sa, l.source_interface, links, l.id);
      const rb = resolveEnd(b, sb, l.target_interface, links, l.id);
      if (ra.error || rb.error) {
        failures.set(key, sig);
        report(`Link ${a.name} ↔ ${b.name} not created in GNS3: ${ra.error ?? rb.error}`);
        continue;
      }
      const ifacePatch: Partial<OnopsLink> = {};
      if (l.source_interface !== ra.port!.name) ifacePatch.source_interface = ra.port!.name;
      if (l.target_interface !== rb.port!.name) ifacePatch.target_interface = rb.port!.name;
      try {
        const res = await client.gns3CreateLink(
          projectId,
          { node_id: sa.gns3Id, adapter_number: ra.port!.adapter_number, port_number: ra.port!.port_number },
          { node_id: sb.gns3Id, adapter_number: rb.port!.adapter_number, port_number: rb.port!.port_number },
        );
        if (stale()) return;
        failures.delete(key);
        useTopology.getState().patchLink(l.id, { ...ifacePatch, gns3_link_id: res.link_id });
        const now = useTopology.getState().links.find((x) => x.id === l.id)!;
        shadowLinks.set(l.id, { gns3Id: res.link_id, sig: linkSig(now), a: a.id, b: b.id });
      } catch (e) {
        if (stale()) return;
        failures.set(key, sig);
        report(`Link ${a.name} ↔ ${b.name} not created in GNS3: ${errText(e)}`);
      }
    }
  }
}

let running: Promise<void> | null = null;
let again = false;

function kick(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    useGns3SyncUi.setState({ busy: true });
    try {
      let rounds = 0;
      do {
        again = false;
        await reconcileOnce();
        rounds += 1;
      } while (again && rounds < 20);
    } finally {
      running = null;
      useGns3SyncUi.setState({ busy: false });
    }
  })();
  return running;
}

let timer: ReturnType<typeof setTimeout> | null = null;
const DEBOUNCE_MS = 400;

function schedule(): void {
  if (!canSync()) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void kick();
  }, DEBOUNCE_MS);
}

/** Push pending canvas changes now and wait for them. Resolves with the
 *  problems hit along the way (empty when everything went through, or when
 *  the canvas isn't linked to a connected GNS3 project). */
export async function flushGns3(): Promise<string[]> {
  if (!canSync()) return [];
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const collected: string[] = [];
  collectors.add(collected);
  try {
    await kick();
    // A run that was already going may have missed the latest edits.
    if (again || running) await kick();
  } finally {
    collectors.delete(collected);
  }
  return collected;
}

// ---- refresh ------------------------------------------------------------------

function mergeNetops(cur: NetopsConfig | undefined, fresh: NetopsConfig | undefined): NetopsConfig | undefined {
  if (!fresh) return cur;
  if (!cur) return fresh;
  return {
    ...fresh,
    vendor: cur.vendor || fresh.vendor,
    credential_ref: cur.credential_ref || fresh.credential_ref || "",
    transport: cur.transport ?? fresh.transport,
    mgmt_ip: cur.mgmt_ip ?? "",
    ...(cur.mgmt_port ? { mgmt_port: cur.mgmt_port } : {}),
    ...(cur.tags ? { tags: cur.tags } : {}),
  };
}

const DRAWING_PREFIX = "gns3-drawing-";

/** What the canvas and GNS3 last agreed on, as saved in the `.onops` file
 *  (`gns3.baseline`). Keyed by canvas ids; positions are GNS3 coordinates. */
export interface Gns3Baseline {
  project_id: string;
  nodes: Record<string, { node_id: string; name: string; x: number; y: number }>;
  links: Record<string, { link_id: string; sig: string; a: string; b: string }>;
}

function emptyBaseline(projectId: string): Gns3Baseline {
  return { project_id: projectId, nodes: {}, links: {} };
}

/** Read a baseline from a file, or null if it's missing or malformed. */
export function readGns3Baseline(raw: unknown, projectId: string): Gns3Baseline | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Gns3Baseline>;
  if (r.project_id !== projectId || typeof r.nodes !== "object" || typeof r.links !== "object") return null;
  const out = emptyBaseline(projectId);
  for (const [cid, n] of Object.entries(r.nodes ?? {})) {
    if (n && typeof n.node_id === "string" && typeof n.name === "string" && Number.isFinite(n.x) && Number.isFinite(n.y)) {
      out.nodes[cid] = { node_id: n.node_id, name: n.name, x: n.x, y: n.y };
    }
  }
  for (const [cid, l] of Object.entries(r.links ?? {})) {
    if (l && typeof l.link_id === "string" && typeof l.sig === "string" && typeof l.a === "string" && typeof l.b === "string") {
      out.links[cid] = { link_id: l.link_id, sig: l.sig, a: l.a, b: l.b };
    }
  }
  return out;
}

/** Merge the GNS3 project's current state into the canvas, relative to
 *  `baseline` (what both last agreed on):
 *  - changed only in GNS3 (e.g. in the GNS3 GUI) -> taken onto the canvas;
 *  - changed only on the canvas -> kept; the sync then pushes it to GNS3;
 *  - changed in both -> GNS3 wins, and a note says so.
 *  Nodes and links GNS3 has that the baseline doesn't are added; canvas
 *  items that were deleted in GNS3 are dropped. With an empty baseline this
 *  is "GNS3 wins" throughout. The canvas keeps its ids, symbols, per-device
 *  settings, annotations and nodes not yet created in GNS3.
 *  Returns the merged canvas, the new baseline, and notes for the user. */
export function mergeGns3ThreeWay(
  nodes: OnopsNode[],
  links: OnopsLink[],
  baseline: Gns3Baseline,
  doc: unknown,
): { nodes: OnopsNode[]; links: OnopsLink[]; baseline: Gns3Baseline; notes: string[] } {
  const fresh = parseDocument(doc);
  const freshNode = new Map<string, OnopsNode>();
  for (const n of fresh.nodes) {
    if (!n.id.startsWith(DRAWING_PREFIX) && n.gns3?.node_id) freshNode.set(n.gns3.node_id, n);
  }
  const freshLink = new Map<string, OnopsLink>();
  for (const l of fresh.links) freshLink.set(l.gns3_link_id ?? l.id, l);
  const canvasNode = new Map(nodes.map((n) => [n.id, n]));
  const canvasLink = new Map(links.map((l) => [l.id, l]));

  const notes: string[] = [];
  const next = emptyBaseline(baseline.project_id);
  const outNodes: OnopsNode[] = fresh.nodes.filter((n) => n.id.startsWith(DRAWING_PREFIX));
  const cidFor = new Map<string, string>(); // GNS3 node id -> canvas id
  const usedNodes = new Set<string>(); // GNS3 node ids placed on the canvas
  const seenCanvas = new Set<string>();

  const fromFresh = (c: OnopsNode, f: OnopsNode, name: string, x: number, y: number): OnopsNode => ({
    ...c,
    name,
    x,
    y,
    node_type: f.node_type,
    gns3: { ...f.gns3!, vendor_reason: c.gns3?.vendor_reason ?? f.gns3?.vendor_reason },
    netops: mergeNetops(c.netops, f.netops),
  });
  const place = (cid: string, f: OnopsNode, node: OnopsNode, base: { name: string; x: number; y: number }) => {
    const gid = f.gns3!.node_id;
    usedNodes.add(gid);
    cidFor.set(gid, cid);
    outNodes.push(node);
    next.nodes[cid] = { node_id: gid, ...base };
  };

  // Nodes both sides knew about.
  for (const [cid, b] of Object.entries(baseline.nodes)) {
    seenCanvas.add(cid);
    const f = freshNode.get(b.node_id);
    const c = canvasNode.get(cid);
    if (!f || usedNodes.has(b.node_id)) {
      if (c && !f) {
        const p = gns3Position(c);
        if (c.name !== b.name || p.x !== b.x || p.y !== b.y) {
          notes.push(`${c.name} was deleted in GNS3, so your changes to it were dropped.`);
        }
      }
      continue;
    }
    const fp = gns3Position(f);
    const gRenamed = f.name !== b.name;
    const gMoved = fp.x !== b.x || fp.y !== b.y;
    if (!c) {
      if (gRenamed || gMoved) {
        notes.push(`${f.name} was changed in GNS3 after you deleted it here, so it was kept.`);
        place(cid, f, { ...f, id: cid }, { name: f.name, ...fp });
      } else {
        // Deleted on the canvas only: stays in the baseline so the sync
        // deletes it in GNS3.
        next.nodes[cid] = b;
        usedNodes.add(b.node_id);
      }
      continue;
    }
    const cp = gns3Position(c);
    let name = c.name;
    let baseName = b.name;
    if (gRenamed) {
      if (c.name !== b.name && c.name !== f.name) {
        notes.push(`${b.name} was renamed in both places; kept GNS3's name ${f.name}.`);
      }
      name = baseName = f.name;
    }
    let { x, y } = c;
    let base = { x: b.x, y: b.y };
    if (gMoved) {
      if ((cp.x !== b.x || cp.y !== b.y) && (cp.x !== fp.x || cp.y !== fp.y)) {
        notes.push(`${f.name} was moved in both places; kept its GNS3 position.`);
      }
      x = f.x;
      y = f.y;
      base = fp;
    }
    place(cid, f, fromFresh(c, f, name, x, y), { name: baseName, ...base });
  }

  // Everything else on the canvas.
  for (const c of nodes) {
    if (seenCanvas.has(c.id) || c.id.startsWith(DRAWING_PREFIX)) continue;
    const gid = isGns3Managed(c) ? c.gns3!.node_id : "";
    if (gid) {
      const f = freshNode.get(gid);
      if (!f || usedNodes.has(gid)) continue; // deleted in GNS3
      place(c.id, f, fromFresh(c, f, f.name, f.x, f.y), { name: f.name, ...gns3Position(f) });
      continue;
    }
    outNodes.push(c); // annotation, canvas-only device, or not created yet
  }

  // Added in GNS3.
  for (const [gid, f] of freshNode) {
    if (!usedNodes.has(gid)) place(f.id, f, f, { name: f.name, ...gns3Position(f) });
  }

  const live = new Set(outNodes.map((n) => n.id));
  const asCanvas = (f: OnopsLink, id: string, cur?: OnopsLink): OnopsLink | null => {
    const source = cidFor.get(f.source);
    const target = cidFor.get(f.target);
    if (!source || !target || !live.has(source) || !live.has(target)) return null;
    return {
      ...(cur ?? {}),
      ...f,
      id,
      source,
      target,
      gns3_link_id: f.gns3_link_id ?? f.id,
      source_handle: cur?.source_handle,
      target_handle: cur?.target_handle,
    };
  };
  const label = (l: OnopsLink) =>
    `${canvasNode.get(l.source)?.name ?? "?"} ↔ ${canvasNode.get(l.target)?.name ?? "?"}`;

  const outLinks: OnopsLink[] = [];
  const usedLinks = new Set<string>();
  const seenLinks = new Set<string>();
  const keep = (l: OnopsLink, gid: string, sig = linkSig(l)) => {
    usedLinks.add(gid);
    outLinks.push(l);
    next.links[l.id] = { link_id: gid, sig, a: l.source, b: l.target };
  };

  for (const [cid, b] of Object.entries(baseline.links)) {
    seenLinks.add(cid);
    const f = freshLink.get(b.link_id);
    const c = canvasLink.get(cid);
    const fc = f && !usedLinks.has(b.link_id) ? asCanvas(f, cid, c) : null;
    if (!fc) {
      if (c && !f && linkSig(c) !== b.sig) {
        notes.push(`The link ${label(c)} was deleted in GNS3, so your change to it was dropped.`);
      }
      continue;
    }
    const gSig = linkSig(fc);
    if (!c) {
      if (gSig !== b.sig) {
        notes.push(`The link ${label(fc)} was changed in GNS3 after you deleted it here, so it was kept.`);
        keep(fc, b.link_id, gSig);
      } else {
        next.links[cid] = b; // deleted on the canvas only: the sync deletes it
        usedLinks.add(b.link_id);
      }
      continue;
    }
    const cSig = linkSig(c);
    if (gSig !== b.sig) {
      if (cSig !== b.sig && cSig !== gSig) {
        notes.push(`The link ${label(c)} was changed in both places; kept GNS3's version.`);
      }
      keep(fc, b.link_id, gSig);
    } else if (live.has(c.source) && live.has(c.target)) {
      // Unchanged in GNS3: keep the canvas version; the sync pushes any change.
      usedLinks.add(b.link_id);
      outLinks.push({ ...c, gns3_link_id: b.link_id });
      next.links[cid] = b;
    }
  }

  for (const c of links) {
    if (seenLinks.has(c.id)) continue;
    // Files from before gns3_link_id existed use the GNS3 link id as the id.
    const gid = c.gns3_link_id ?? (freshLink.has(c.id) ? c.id : undefined);
    if (gid) {
      const f = freshLink.get(gid);
      const fc = f && !usedLinks.has(gid) ? asCanvas(f, c.id, c) : null;
      if (fc) keep(fc, gid);
      continue; // otherwise deleted in GNS3
    }
    if (live.has(c.source) && live.has(c.target)) outLinks.push(c); // not in GNS3 yet / canvas-only
  }

  for (const [gid, f] of freshLink) {
    if (usedLinks.has(gid)) continue;
    const fc = asCanvas(f, f.id);
    if (fc) keep(fc, gid);
  }

  // A baseline link only makes sense between baseline nodes.
  for (const [cid, l] of Object.entries(next.links)) {
    if (!next.nodes[l.a] || !next.nodes[l.b]) delete next.links[cid];
  }
  return { nodes: outNodes, links: outLinks, baseline: next, notes };
}

/** GNS3-wins merge (no baseline): what a refresh does when it has nothing to
 *  compare against. */
export function mergeGns3Refresh(
  nodes: OnopsNode[],
  links: OnopsLink[],
  doc: unknown,
): { nodes: OnopsNode[]; links: OnopsLink[] } {
  const r = mergeGns3ThreeWay(nodes, links, emptyBaseline(""), doc);
  return { nodes: r.nodes, links: r.links };
}

/** The shadow as a saveable baseline, or null when there's none. */
export function exportGns3Baseline(): Gns3Baseline | null {
  if (!shadowProject) return null;
  const out = emptyBaseline(shadowProject);
  for (const [cid, s] of shadowNodes) out.nodes[cid] = { node_id: s.gns3Id, name: s.name, x: s.x, y: s.y };
  for (const [cid, s] of shadowLinks) out.links[cid] = { link_id: s.gns3Id, sig: s.sig, a: s.a, b: s.b };
  return out;
}

/** Make `baseline` the shadow the sync diffs the canvas against. */
function installShadow(baseline: Gns3Baseline): void {
  resetGns3Shadow();
  shadowProject = baseline.project_id;
  const byId = new Map(useTopology.getState().nodes.map((n) => [n.id, n]));
  for (const [cid, b] of Object.entries(baseline.nodes)) {
    const n = byId.get(cid);
    const meta: Gns3NodeMeta =
      n?.gns3?.node_id === b.node_id ? n.gns3 : { project_id: baseline.project_id, node_id: b.node_id };
    shadowNodes.set(cid, {
      gns3Id: b.node_id,
      name: b.name,
      x: b.x,
      y: b.y,
      meta,
      ...(n?.netops?.console_port
        ? { console: { console_host: n.netops.console_host, console_port: n.netops.console_port } }
        : {}),
    });
  }
  for (const [cid, l] of Object.entries(baseline.links)) {
    shadowLinks.set(cid, { gns3Id: l.link_id, sig: l.sig, a: l.a, b: l.b });
  }
}

let refreshing: { loadSeq: number; promise: Promise<void> } | null = null;

/** Re-read the linked GNS3 project and merge it into the canvas, three-way
 *  against what both last agreed on: the live baseline during a session, or
 *  the one saved in the file when it was just opened. Local edits waiting to
 *  be pushed go out first. */
export function refreshFromGns3(): Promise<void> {
  const loadSeq = useTopology.getState().loadSeq;
  // A refresh started for a previous document can't stand in for this one.
  if (refreshing && refreshing.loadSeq === loadSeq) return refreshing.promise;
  const run: { loadSeq: number; promise: Promise<void> } = { loadSeq, promise: Promise.resolve() };
  /** Another document was opened while a GNS3 call was in flight. */
  const stale = () => useTopology.getState().loadSeq !== loadSeq;
  run.promise = (async () => {
    const { client, live } = useGns3.getState();
    const link = useTopology.getState().gns3Link;
    if (!client || !link || !live) {
      throw new Error("Not connected to this project's GNS3 server.");
    }
    useGns3SyncUi.setState({ busy: true });
    try {
      const inSession = gns3ShadowReady();
      let statusBefore: string | undefined;
      if (inSession) {
        await flushGns3();
        if (stale()) return;
      } else {
        // Reading the project opens it on the server; remember whether it
        // was closed, so moving on closes it again.
        try {
          statusBefore = (await client.gns3Projects()).find((p) => p.project_id === link.project_id)?.status;
        } catch {
          /* unknown: treat as already open */
        }
      }
      const baseline =
        (inSession ? exportGns3Baseline() : readGns3Baseline(useTopology.getState().savedGns3Baseline, link.project_id)) ??
        emptyBaseline(link.project_id);
      const defaults = loadTemplateDefaults();
      const doc = await client.gns3Import(link.project_id, vendorOverrides(defaults));
      if (statusBefore) noteGns3ProjectOpened(link.project_id, statusBefore);
      applyCredentialDefaults(doc, defaults);
      const s = useTopology.getState();
      // Another document opened meanwhile (even the same project re-imported:
      // its canvas and baseline are not the ones this refresh read against).
      if (stale() || s.gns3Link?.project_id !== link.project_id) return;
      const merged = mergeGns3ThreeWay(s.nodes, s.links, baseline, doc);
      s.applyGns3Refresh(merged.nodes, merged.links);
      installShadow(merged.baseline);
      for (const n of merged.notes) report(n);
      // Push canvas edits made while disconnected, and create nodes added
      // on the canvas meanwhile.
      void kick();
    } finally {
      if (refreshing === run) {
        refreshing = null;
        useGns3SyncUi.setState({ busy: running !== null });
      }
    }
  })();
  refreshing = run;
  return run.promise;
}

// ---- closing projects ----------------------------------------------------------

/** Projects this app opened on the server (they were closed before), so it
 *  can close them again when the user moves on. */
const openedByUs = new Set<string>();

/** Record that a project was just opened by importing it. */
export function noteGns3ProjectOpened(projectId: string, statusBefore: string): void {
  if (statusBefore === "closed") openedByUs.add(projectId);
  else openedByUs.delete(projectId);
}

async function runningNodes(projectId: string): Promise<string[]> {
  const { client } = useGns3.getState();
  if (!client) return [];
  const nodes = await client.gns3Status(projectId);
  return nodes.filter((n) => n.status === "started" || n.status === "suspended").map((n) => n.name);
}

/** Close a project on the server, asking first when nodes are running
 *  (GNS3 stops them). Resolves false if the user said no. */
export async function closeGns3Project(projectId: string, name: string): Promise<boolean> {
  const { client } = useGns3.getState();
  if (!client) throw new Error("Not connected to a GNS3 server.");
  const running = await runningNodes(projectId);
  if (running.length > 0) {
    const list = running.length <= 5 ? running.join(", ") : `${running.slice(0, 5).join(", ")} and ${running.length - 5} more`;
    const message = `GNS3 stops its running nodes: ${list}.`;
    if (!(await confirmDialog({ title: `Close ${name} on the GNS3 server?`, message, confirmLabel: "Close project" }))) return false;
  }
  await client.gns3CloseProject(projectId);
  openedByUs.delete(projectId);
  return true;
}

/** Close a project this app opened, once the user has moved on from it —
 *  unless something in it is running (closing would stop it). */
async function closeIfLeftIdle(projectId: string, serverUrl: string): Promise<void> {
  if (!openedByUs.has(projectId)) return;
  if (useTopology.getState().gns3Link?.project_id === projectId) return; // reopened
  // Not `live`: that follows the open document, which is no longer this one.
  const { client, connectedUrl } = useGns3.getState();
  if (!client || connectedUrl !== serverUrl) return;
  try {
    if ((await runningNodes(projectId)).length > 0) return;
    await client.gns3CloseProject(projectId);
    openedByUs.delete(projectId);
  } catch {
    /* best effort: it just stays open */
  }
}

// ---- wiring -------------------------------------------------------------------

let installed = false;

/** Start watching the editor and the GNS3 connection. Idempotent. */
export function installGns3Sync(): void {
  if (installed) return;
  installed = true;
  // Saved files carry the baseline, so reopening can tell edits made here
  // from changes made in GNS3 (see mergeGns3ThreeWay).
  setGns3BaselineProvider(() => {
    const link = useTopology.getState().gns3Link;
    return link && shadowProject === link.project_id ? exportGns3Baseline() : null;
  });
  useTopology.subscribe((s, prev) => {
    if (s.loadSeq !== prev.loadSeq) {
      // A different document: its baseline (if any) is set by whoever
      // loaded it (import), or by a refresh once connected (file open).
      resetGns3Shadow();
      useGns3SyncUi.getState().dismissAll();
      const left = prev.gns3Link;
      if (left && left.project_id !== s.gns3Link?.project_id) {
        // Let the new document settle (it may be the same project re-imported).
        setTimeout(() => void closeIfLeftIdle(left.project_id, left.server_url), 1000);
      }
      return;
    }
    if (s.nodes !== prev.nodes || s.links !== prev.links) schedule();
  });
  useGns3.subscribe((g, prev) => {
    if (g.connectedUrl !== prev.connectedUrl) templateCache = null;
    if (!g.live || (prev.live && g.link === prev.link)) return;
    if (gns3ShadowReady()) schedule();
    else if (useTopology.getState().gns3Link) {
      // Opened from a file: GNS3 may have changed since it was saved.
      refreshFromGns3().catch((e) => report(`Couldn't refresh from GNS3: ${errText(e)}`));
    }
  });
}

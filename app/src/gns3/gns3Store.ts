/**
 * Live link between the open document and the GNS3 project it came from:
 * which server the sidecar is connected to, each node's run state (polled),
 * and start/stop/reload actions, one node or many at a time.
 */

import { useEffect } from "react";
import { create } from "zustand";
import type { Gns3NodeAction, Gns3NodeStatus, SidecarClient } from "../lib/sidecar";
import { SidecarError } from "../lib/sidecar";
import type { Gns3Link, OnopsNode, SelectionItem } from "../editor/topologyStore";
import { confirmDialog } from "../ui/notify";
import { reportGns3Issue } from "./gns3Issues";

const POLL_MS = 5000;

export interface Gns3State {
  client: SidecarClient | null;
  link: Gns3Link | null;
  /** Server the sidecar is connected to (normalized URL), if any. */
  connectedUrl: string | null;
  /** True when the sidecar is connected to the open document's server. */
  live: boolean;
  /** node_id -> "started" | "stopped" | "suspended" | "always_on" | null */
  status: Record<string, string | null>;
  busy: Record<string, boolean>;
  error: string | null;

  setConnected(url: string | null): void;
  applyStatus(nodes: Gns3NodeStatus[]): void;
  refresh(): Promise<void>;
  act(action: Gns3NodeAction, nodeIds?: string[]): Promise<void>;
}

let refreshInFlightProject: string | null = null;

export const useGns3 = create<Gns3State>((set, get) => ({
  client: null,
  link: null,
  connectedUrl: null,
  live: false,
  status: {},
  busy: {},
  error: null,

  setConnected(url) {
    const link = get().link;
    set({ connectedUrl: url, live: !!url && !!link && link.server_url === url });
  },

  applyStatus(nodes) {
    const status: Record<string, string | null> = {};
    for (const n of nodes) status[n.node_id] = n.status;
    // Keep the same object (and skip set() completely) when nothing changed so
    // 5s background polling never wakes Zustand subscribers unnecessarily.
    const prev = get().status;
    const same =
      Object.keys(prev).length === nodes.length &&
      nodes.every((n) => prev[n.node_id] === n.status);
    if (same) {
      if (get().error !== null) set({ error: null });
    } else {
      set({ status, error: null });
    }
  },

  async refresh() {
    const { client, link, live } = get();
    if (!client || !link || !live) return;
    const projectId = link.project_id;
    if (refreshInFlightProject === projectId) return;
    refreshInFlightProject = projectId;
    try {
      const nodes = await client.gns3Status(projectId);
      if (get().link?.project_id !== projectId) return;
      get().applyStatus(nodes);
    } catch (e) {
      if (get().link?.project_id !== projectId) return;
      if (e instanceof SidecarError && e.status === 409) {
        // Sidecar lost the connection (e.g. it restarted).
        set({ connectedUrl: null, live: false });
      } else {
        set({ error: e instanceof SidecarError ? e.detail : String(e) });
      }
    } finally {
      if (refreshInFlightProject === projectId) refreshInFlightProject = null;
    }
  },

  async act(action, nodeIds) {
    const { client, link } = get();
    if (!client || !link) return;
    const ids = nodeIds ?? Object.keys(get().status);
    set((s) => ({ busy: { ...s.busy, ...Object.fromEntries(ids.map((id) => [id, true])) } }));
    try {
      const res = await client.gns3NodeAction(link.project_id, action, nodeIds);
      get().applyStatus(res.nodes);
      const names = new Map(res.nodes.map((n) => [n.node_id, n.name]));
      for (const f of res.failures) {
        reportGns3Issue(`Couldn't ${action} ${names.get(f.node_id) ?? f.node_id}: ${f.error}`);
      }
    } catch (e) {
      const detail = e instanceof SidecarError ? e.detail : e instanceof Error ? e.message : String(e);
      reportGns3Issue(`Couldn't ${action} GNS3 nodes: ${detail}`);
    } finally {
      set((s) => {
        const busy = { ...s.busy };
        for (const id of ids) delete busy[id];
        return { busy };
      });
    }
  },
}));

// ---- bulk power actions -------------------------------------------------------

/** GNS3 node ids each power action applies to: Start takes stopped or paused
 *  nodes, Stop and Reload take running ones. Always-on built-ins and nodes
 *  with no known status are in neither. */
export interface Gns3PowerTargets {
  start: string[];
  running: string[];
}

export function gns3PowerTargets(
  nodeIds: Iterable<string>,
  status: Record<string, string | null>,
): Gns3PowerTargets {
  const out: Gns3PowerTargets = { start: [], running: [] };
  for (const id of nodeIds) {
    const st = status[id];
    if (st === "stopped" || st === "suspended") out.start.push(id);
    else if (st === "started") out.running.push(id);
  }
  return out;
}

/** Targets among every node of the linked project; none while disconnected. */
export function projectPowerTargets(): Gns3PowerTargets {
  const { live, status } = useGns3.getState();
  return gns3PowerTargets(live ? Object.keys(status) : [], status);
}

/** Targets among the selected canvas nodes (nodes not created in GNS3 yet,
 *  shapes and text don't count); none while disconnected. */
export function selectionPowerTargets(
  nodes: readonly Pick<OnopsNode, "id" | "shape" | "gns3">[],
  selection: readonly SelectionItem[],
): Gns3PowerTargets {
  const { live, status } = useGns3.getState();
  const picked = new Set(selection.filter((s) => s.kind === "node").map((s) => s.id));
  const ids = live
    ? nodes.filter((n) => picked.has(n.id) && !n.shape && n.gns3?.node_id).map((n) => n.gns3!.node_id)
    : [];
  return gns3PowerTargets(ids, status);
}

const VERB: Record<Gns3NodeAction, string> = { start: "Start", stop: "Stop", reload: "Reload" };

const nodeCount = (n: number) => `${n} GNS3 node${n === 1 ? "" : "s"}`;

function confirmPower(action: Gns3NodeAction, title: string, prefix = ""): Promise<boolean> {
  return confirmDialog({
    title,
    message: `${prefix}Running config that hasn't been saved on the device is lost.`,
    confirmLabel: VERB[action],
    danger: true,
  });
}

/** Run a power action on the given GNS3 nodes. Stopping or reloading more
 *  than one asks first: unsaved running config is lost. */
export async function runGns3Power(action: Gns3NodeAction, nodeIds: string[]): Promise<void> {
  if (nodeIds.length === 0) return;
  if (action !== "start" && nodeIds.length > 1) {
    if (!(await confirmPower(action, `${VERB[action]} ${nodeCount(nodeIds.length)}?`))) return;
  }
  await useGns3.getState().act(action, nodeIds);
}

/** Start every stopped or paused node, or stop every running one (asking
 *  first). `onGo` runs once the action is going ahead. */
export async function runGns3PowerAll(action: "start" | "stop", onGo?: () => void): Promise<void> {
  const pick = () => {
    const t = projectPowerTargets();
    return action === "start" ? t.start : t.running;
  };
  const before = pick().length;
  if (before === 0) return;
  if (action === "stop") {
    const ok = await confirmPower("stop", "Stop all running GNS3 nodes?", `This affects ${nodeCount(before)}. `);
    if (!ok) return;
  }
  // Re-read: polling may have changed node states while the dialog was open.
  const ids = pick();
  if (ids.length === 0) return;
  onGo?.();
  await useGns3.getState().act(action, ids);
}

/** A command palette entry; matches editor/CommandPalette's Command. */
interface PaletteCommand {
  id: string;
  group: string;
  title: string;
  disabled: boolean;
  run(): void;
}

/** Command palette entries for the linked project (none when not linked). */
export function gns3PowerCommands(): PaletteCommand[] {
  if (!useGns3.getState().link) return [];
  const t = projectPowerTargets();
  return [
    {
      id: "gns3.startAll",
      group: "GNS3",
      title: "Start all GNS3 nodes",
      disabled: t.start.length === 0,
      run: () => void runGns3PowerAll("start"),
    },
    {
      id: "gns3.stopAll",
      group: "GNS3",
      title: "Stop all GNS3 nodes",
      disabled: t.running.length === 0,
      run: () => void runGns3PowerAll("stop"),
    },
  ];
}

/** The store's view of a (possibly new) sidecar client and open document.
 *  A different client instance means the sidecar was respawned: its GNS3
 *  connection died with it, so drop `connectedUrl`/`live` right away (the
 *  reconnect effect then starts immediately instead of after a failed poll).
 *  The first client (initial mount) keeps whatever is there. */
export function gns3StateFor(
  s: Pick<Gns3State, "client" | "link" | "status" | "connectedUrl">,
  sidecar: SidecarClient | null,
  link: Gns3Link | null,
): Partial<Gns3State> {
  const replaced = !!s.client && s.client !== sidecar;
  const connectedUrl = replaced ? null : s.connectedUrl;
  return {
    client: sidecar,
    link,
    status: link?.project_id === s.link?.project_id ? s.status : {},
    ...(replaced ? { connectedUrl: null } : {}),
    live: !!link && !!connectedUrl && link.server_url === connectedUrl,
  };
}

/** Keep the GNS3 store in step with the sidecar and the open document:
 *  reconnect with the remembered server profile when the document is linked
 *  to it, then poll node status while connected. */
export function useGns3Sync(sidecar: SidecarClient | null, link: Gns3Link | null): void {
  const connectedUrl = useGns3((s) => s.connectedUrl);

  useEffect(() => {
    useGns3.setState((s) => gns3StateFor(s, sidecar, link));
  }, [sidecar, link]);

  // Reconnect silently when a remembered profile matches this document.
  useEffect(() => {
    if (!sidecar || !link || connectedUrl === link.server_url) return;
    let cancelled = false;
    void (async () => {
      const profile = await window.api.gns3.getProfile().catch(() => null);
      if (!profile || profile.url !== link.server_url) return;
      if (profile.username && !profile.hasPassword) return;
      try {
        const res = await window.api.gns3.connect({
          url: profile.url,
          username: profile.username,
          remember: true,
        });
        if (!cancelled) useGns3.getState().setConnected(res.url);
      } catch {
        /* server offline: stay disconnected, the inspector says so */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sidecar, link, connectedUrl]);

  useEffect(() => {
    if (!sidecar || !link || connectedUrl !== link.server_url) return;
    void useGns3.getState().refresh();
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void useGns3.getState().refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [sidecar, link, connectedUrl]);
}

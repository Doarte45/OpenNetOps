/**
 * Live link between the open document and the GNS3 project it came from:
 * which server the sidecar is connected to, each node's run state (polled),
 * and start/stop/reload actions.
 */

import { useEffect } from "react";
import { create } from "zustand";
import type { Gns3NodeAction, Gns3NodeStatus, SidecarClient } from "../lib/sidecar";
import { SidecarError } from "../lib/sidecar";
import type { Gns3Link } from "../editor/topologyStore";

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
      get().applyStatus(await client.gns3NodeAction(link.project_id, action, nodeIds));
    } catch (e) {
      set({ error: e instanceof SidecarError ? e.detail : String(e) });
    } finally {
      set((s) => {
        const busy = { ...s.busy };
        for (const id of ids) delete busy[id];
        return { busy };
      });
    }
  },
}));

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

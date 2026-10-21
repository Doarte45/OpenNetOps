import { create } from "zustand";
import type { ChatSession } from "./chatSessionStore";

// Chats double as "threads": units of network work (an incident, an audit, a
// change) with a lifecycle. The inbox lists them across every topology, the
// canvas highlights what the open one touched, and finished ones are settled.

export function isSettled(s: ChatSession): boolean {
  return s.status === "settled";
}

/** Display name for a topology group: the file's basename without `.onops`. */
export function topologyLabel(path: string | null): string {
  if (path === null) return "Unsaved project";
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.onops$/i, "");
}

export interface ThreadGroup {
  topologyPath: string | null;
  label: string;
  /** True for the topology currently open on the canvas. */
  current: boolean;
  threads: ChatSession[];
}

export interface ThreadInboxModel {
  groups: ThreadGroup[];
  /** Settled threads from every topology, most recently settled first. */
  settled: ChatSession[];
}

/**
 * Arrange threads for the inbox. Open threads are grouped by topology (the
 * current one first, then by most recent activity), newest first inside each
 * group. Empty placeholder chats are hidden unless active, and the active
 * chat always gets a row so a fresh thread is visible before its first send.
 */
export function buildInbox(
  sessions: ChatSession[],
  currentPath: string | null,
  activeId: string | null,
): ThreadInboxModel {
  const visible = sessions.filter((s) => s.messages.length > 0 || s.id === activeId);
  const byPath = new Map<string | null, ChatSession[]>();
  const settled: ChatSession[] = [];
  for (const s of visible) {
    if (isSettled(s)) {
      settled.push(s);
      continue;
    }
    const list = byPath.get(s.topologyPath);
    if (list) list.push(s);
    else byPath.set(s.topologyPath, [s]);
  }
  // The current topology is listed even with no open threads, so "+" has a
  // visible home.
  if (!byPath.has(currentPath)) byPath.set(currentPath, []);

  const groups: ThreadGroup[] = [...byPath.entries()].map(([path, threads]) => ({
    topologyPath: path,
    label: topologyLabel(path),
    current: path === currentPath,
    threads: threads.slice().sort((a, b) => b.updatedAt - a.updatedAt),
  }));
  const lastActivity = (g: ThreadGroup) => g.threads[0]?.updatedAt ?? 0;
  groups.sort((a, b) => Number(b.current) - Number(a.current) || lastActivity(b) - lastActivity(a));

  settled.sort((a, b) => (b.settledAt ?? b.updatedAt) - (a.settledAt ?? a.updatedAt));
  return { groups, settled };
}

/** How a thread used a device: ran show commands, or pushed config. */
export type DeviceTouch = "show" | "config";

/**
 * Devices a thread ran commands against, read from its run_commands tool
 * calls (agent and quick-action alike). Config wins over show for a device
 * touched both ways.
 */
export function threadDevices(messages: unknown[]): Record<string, DeviceTouch> {
  const out: Record<string, DeviceTouch> = {};
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const msg = m as { role?: unknown; content?: unknown };
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const c of msg.content) {
      if (!c || typeof c !== "object") continue;
      const call = c as { type?: unknown; name?: unknown; arguments?: unknown };
      if (call.type !== "toolCall" || call.name !== "run_commands") continue;
      const batches = (call.arguments as { batches?: unknown } | null)?.batches;
      if (!Array.isArray(batches)) continue;
      for (const b of batches) {
        const batch = b as { device?: unknown; mode?: unknown } | null;
        if (!batch || typeof batch.device !== "string") continue;
        if (batch.mode === "config") out[batch.device] = "config";
        else if (!out[batch.device]) out[batch.device] = "show";
      }
    }
  }
  return out;
}

/** What the active thread is doing right now. Only one agent runs at a time,
 *  so only the active thread ever has a live phase. */
export type LivePhase = "working" | "approval";

interface ThreadActivityState {
  live: { sessionId: string; phase: LivePhase } | null;
  /** Devices the active thread touched, keyed by device name. */
  devices: Record<string, DeviceTouch>;
  setLive(live: { sessionId: string; phase: LivePhase } | null): void;
  setDevices(devices: Record<string, DeviceTouch>): void;
}

export const useThreadActivity = create<ThreadActivityState>((set) => ({
  live: null,
  devices: {},
  setLive(live) {
    set({ live });
  },
  setDevices(devices) {
    set({ devices });
  },
}));

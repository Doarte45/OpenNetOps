import { create } from "zustand";
import type { AgentHarness, ChatSessionRecord } from "../types/api";
import { isSummaryMessage } from "./compaction";
import { addUsage, NO_USAGE, type SessionUsage } from "./sessionUsage";
import { conversationOf } from "./transcript";

/** Local in-renderer copy of a persisted chat session. Mirrors the main-process
 *  ChatSessionRecord exactly; `messages` is opaque to this store (the Agent
 *  owns the runtime shape — we just persist whatever it produces), except
 *  that the agent's system messages are never kept (see transcript.ts). */
export type ChatSession = ChatSessionRecord;

/** The harness a thread runs on. Threads saved before harnesses existed
 *  were all pi/OpenRouter. */
export function harnessOf(session: Pick<ChatSession, "harness"> | null | undefined): AgentHarness {
  return session?.harness ?? "pi";
}

interface ChatSessionState {
  /** All known sessions, hydrated from main on mount. */
  sessions: ChatSession[];
  /** Id of the chat the renderer is currently showing in the agent panel. */
  activeSessionId: string | null;
  /** True once hydrate() has finished — UI uses this to avoid spawning an
   *  ephemeral chat before persisted ones arrive. */
  hydrated: boolean;
  /** Harness new threads start on: the last one the user picked. */
  defaultHarness: AgentHarness;

  hydrate(): Promise<void>;
  /** Change an empty thread's harness and make it the default for new ones.
   *  Ignored once the thread has messages: its transcript (and, for Claude,
   *  its Claude Code session) belongs to that harness. */
  setHarness(id: string, harness: AgentHarness): void;
  /** Create a fresh empty session, set it active, and persist it if its
   *  topology path is non-null. Returns the new session id. */
  newSessionForPath(topologyPath: string | null): string;
  switchTo(id: string): void;
  rename(id: string, title: string): void;
  /** Move a thread to (or back out of) the Settled section and persist. */
  setSettled(id: string, settled: boolean): void;
  /** Remove a session (locally + on disk). If it was active, the caller is
   *  responsible for choosing a replacement. */
  remove(id: string): Promise<void>;
  /** Replace a session's messages and bump updatedAt; also derives a title
   *  from the first user message if still "New chat". Takes the id explicitly
   *  so a write that lands after a chat switch still hits the chat the
   *  messages came from. Returns the updated session (or null if unknown). */
  updateSessionMessages(id: string, messages: unknown[]): ChatSession | null;
  /** Swap a session's transcript for its compacted form, adding the usage of
   *  the replaced messages to its carried totals, and persist it. */
  applyCompaction(id: string, messages: unknown[], carried: SessionUsage): Promise<void>;
  /** Persist a session to disk (no-op if ephemeral or empty). */
  persistSession(id: string): Promise<void>;
  /** When an ephemeral (path === null) session becomes persistent — i.e. the
   *  user just saved the project to disk — rebind its path and persist. */
  rebindEphemeralToPath(newPath: string): Promise<void>;
  /** Set the titleGenerated flag (and optionally the title) in one update.
   *  Persists when the session has a non-null path and ≥1 message. */
  markTitleGenerated(id: string, title?: string): Promise<void>;
}

function uuid(): string {
  // Browser crypto is fine in the renderer.
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function deriveTitle(messages: unknown[]): string {
  for (const m of messages) {
    if (!m || typeof m !== "object" || isSummaryMessage(m)) continue;
    const msg = m as { role?: string; content?: unknown };
    if (msg.role !== "user") continue;
    if (!Array.isArray(msg.content)) continue;
    const text = msg.content
      .filter(
        (c): c is { type: string; text?: string } =>
          !!c && typeof c === "object" && (c as { type?: unknown }).type === "text",
      )
      .map((c) => c.text ?? "")
      .join("")
      .trim();
    if (text) return text.length > 40 ? `${text.slice(0, 40)}…` : text;
    // An image sent without any text.
    if (msg.content.some((c) => !!c && typeof c === "object" && (c as { type?: unknown }).type === "image")) {
      return "Image";
    }
  }
  return "New chat";
}

/** The in-flight load from disk, shared by concurrent hydrate() calls. */
let hydrating: Promise<void> | null = null;

export const useChatSessions = create<ChatSessionState>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  hydrated: false,
  defaultHarness: "claude",

  hydrate() {
    // Load from disk once. React StrictMode runs mount effects twice in dev,
    // and a second load landing after App created the startup "New chat"
    // used to replace the list, leaving the active id pointing at nothing
    // (the harness chip then showed OpenRouter and couldn't be changed).
    if (get().hydrated) return Promise.resolve();
    hydrating ??= (async () => {
      try {
        const [stored, defaultHarness] = await Promise.all([
          window.api.chats.list(),
          window.api.harness.getDefault(),
        ]);
        // Keep anything created in memory meanwhile (unsaved empty chats).
        set((s) => {
          const ids = new Set(stored.map((x) => x.id));
          return {
            sessions: [...stored, ...s.sessions.filter((x) => !ids.has(x.id))],
            defaultHarness,
            hydrated: true,
          };
        });
      } catch (e) {
        console.warn("[chats] hydrate failed:", e);
        set({ hydrated: true });
      } finally {
        hydrating = null;
      }
    })();
    return hydrating;
  },

  newSessionForPath(topologyPath) {
    // Prune any other zero-message sessions — they were never persisted and
    // were just placeholders. This keeps repeated "open same file" from
    // littering the sidebar with empty stubs.
    const { sessions } = get();
    const pruned = sessions.filter((s) => s.messages.length > 0);
    const now = Date.now();
    const session: ChatSession = {
      id: uuid(),
      title: "New chat",
      topologyPath,
      createdAt: now,
      updatedAt: now,
      messages: [],
      harness: get().defaultHarness,
    };
    set({
      sessions: [...pruned, session],
      activeSessionId: session.id,
    });
    // Intentionally NOT persisting yet — an empty chat shouldn't hit disk.
    // It gets saved on first message via persistActive() in App.tsx.
    return session.id;
  },

  setHarness(id, harness) {
    const session = get().sessions.find((s) => s.id === id);
    if (!session || session.messages.length > 0) return;
    set((s) => ({
      defaultHarness: harness,
      sessions: s.sessions.map((sess) => (sess.id === id ? { ...sess, harness } : sess)),
    }));
    void window.api.harness
      .setDefault(harness)
      .catch((e) => console.warn("[chats] setDefault harness failed:", e));
  },

  switchTo(id) {
    if (get().activeSessionId === id) return;
    set({ activeSessionId: id });
  },

  rename(id, title) {
    const trimmed = title.trim() || "New chat";
    let updated: ChatSession | undefined;
    set((s) => ({
      sessions: s.sessions.map((sess) => {
        if (sess.id !== id) return sess;
        updated = { ...sess, title: trimmed, updatedAt: Date.now() };
        return updated;
      }),
    }));
    // Only persist if the chat has actually been used; otherwise it's still
    // an unsaved placeholder and shouldn't be written to disk.
    if (updated && updated.topologyPath !== null && updated.messages.length > 0) {
      void window.api.chats.save(updated).catch((e) =>
        console.warn("[chats] save (rename) failed:", e),
      );
    }
  },

  setSettled(id, settled) {
    let updated: ChatSession | undefined;
    set((s) => ({
      sessions: s.sessions.map((sess) => {
        if (sess.id !== id) return sess;
        // updatedAt is left alone: settling isn't activity, and bumping it
        // would reorder the inbox under the cursor.
        updated = settled
          ? { ...sess, status: "settled", settledAt: Date.now() }
          : { ...sess, status: "open" };
        return updated;
      }),
    }));
    if (updated && updated.topologyPath !== null && updated.messages.length > 0) {
      void window.api.chats.save(updated).catch((e) =>
        console.warn("[chats] save (settle) failed:", e),
      );
    }
  },

  async remove(id) {
    const target = get().sessions.find((s) => s.id === id);
    set((s) => ({
      sessions: s.sessions.filter((sess) => sess.id !== id),
      activeSessionId: s.activeSessionId === id ? null : s.activeSessionId,
    }));
    // Only call the IPC delete if the chat was ever persisted (it had a path
    // *and* at least one message). Empty / ephemeral chats never hit disk.
    if (target && target.topologyPath !== null && target.messages.length > 0) {
      try {
        await window.api.chats.remove(id);
      } catch (e) {
        console.warn("[chats] remove failed:", e);
      }
    }
  },

  updateSessionMessages(id, transcript) {
    const messages = conversationOf(transcript);
    let updated: ChatSession | null = null;
    set((s) => ({
      sessions: s.sessions.map((sess) => {
        if (sess.id !== id) return sess;
        const title = sess.title === "New chat" ? deriveTitle(messages) : sess.title;
        // New activity in a settled thread reopens it.
        const reopened = sess.status === "settled" && messages.length > sess.messages.length;
        updated = {
          ...sess,
          messages,
          title,
          updatedAt: Date.now(),
          ...(reopened ? { status: "open" as const } : {}),
        };
        return updated;
      }),
    }));
    return updated;
  },

  async applyCompaction(id, transcript, carried) {
    const messages = conversationOf(transcript);
    let updated: ChatSession | undefined;
    set((s) => ({
      sessions: s.sessions.map((sess) => {
        if (sess.id !== id) return sess;
        updated = {
          ...sess,
          messages,
          carriedUsage: addUsage(sess.carriedUsage ?? NO_USAGE, carried),
          updatedAt: Date.now(),
        };
        return updated;
      }),
    }));
    if (updated && updated.topologyPath !== null && updated.messages.length > 0) {
      try {
        await window.api.chats.save(updated);
      } catch (e) {
        console.warn("[chats] applyCompaction save failed:", e);
      }
    }
  },

  async persistSession(id) {
    const active = get().sessions.find((s) => s.id === id);
    if (!active || active.topologyPath === null) return;
    // Skip empty chats — they're placeholders until the user actually says
    // something, so they shouldn't clutter chats.json on every file open.
    if (active.messages.length === 0) return;
    try {
      await window.api.chats.save(active);
    } catch (e) {
      console.warn("[chats] persistSession failed:", e);
    }
  },

  async rebindEphemeralToPath(newPath) {
    const { activeSessionId, sessions } = get();
    if (!activeSessionId) return;
    let updated: ChatSession | undefined;
    set({
      sessions: sessions.map((sess) => {
        if (sess.id !== activeSessionId) return sess;
        if (sess.topologyPath !== null) return sess; // not ephemeral
        updated = { ...sess, topologyPath: newPath, updatedAt: Date.now() };
        return updated;
      }),
    });
    // If the chat is still empty, leave it unsaved — it'll be persisted on
    // first message just like any other newly created session.
    if (updated && updated.messages.length > 0) {
      try {
        await window.api.chats.save(updated);
      } catch (e) {
        console.warn("[chats] rebindEphemeralToPath save failed:", e);
      }
    }
  },

  async markTitleGenerated(id, title) {
    let updated: ChatSession | undefined;
    set((s) => ({
      sessions: s.sessions.map((sess) => {
        if (sess.id !== id) return sess;
        const nextTitle = title && title.trim() ? title.trim() : sess.title;
        updated = {
          ...sess,
          title: nextTitle,
          titleGenerated: true,
          updatedAt: Date.now(),
        };
        return updated;
      }),
    }));
    if (updated && updated.topologyPath !== null && updated.messages.length > 0) {
      try {
        await window.api.chats.save(updated);
      } catch (e) {
        console.warn("[chats] markTitleGenerated save failed:", e);
      }
    }
  },
}));

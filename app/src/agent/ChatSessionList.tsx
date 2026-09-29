import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useChatSessions, type ChatSession } from "./chatSessionStore";
import { formatCost, sessionUsage } from "./sessionUsage";

interface Props {
  /** Currently open topology file path; null for an unsaved project. Sessions
   *  whose topologyPath matches (string equality) are shown. */
  topologyPath: string | null;
  /** Readouts for the active chat (spend, context use), shown in the header
   *  between the title and the buttons. */
  stats?: ReactNode;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Spend for a row in the chat list; nothing for chats that cost nothing. */
function SessionCost({ session }: { session: ChatSession }) {
  const cost = useMemo(
    () => sessionUsage(session.messages, session.carriedUsage).cost,
    [session.messages, session.carriedUsage],
  );
  if (cost <= 0) return null;
  return <span className="chat-menu-cost">{formatCost(cost)}</span>;
}

export function ChatSessionList({ topologyPath, stats }: Props) {
  const sessions = useChatSessions((s) => s.sessions);
  const activeSessionId = useChatSessions((s) => s.activeSessionId);
  const newSessionForPath = useChatSessions((s) => s.newSessionForPath);
  const switchTo = useChatSessions((s) => s.switchTo);
  const rename = useChatSessions((s) => s.rename);
  const remove = useChatSessions((s) => s.remove);

  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  const visible = useMemo<ChatSession[]>(
    () =>
      sessions
        .filter((s) => s.topologyPath === topologyPath)
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions, topologyPath],
  );

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  // Close on outside click / Escape (same pattern as FileMenu).
  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setRenamingId(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        setRenamingId(null);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function startRename(s: ChatSession) {
    setRenamingId(s.id);
    setDraftTitle(s.title);
  }

  function commitRename() {
    if (renamingId) rename(renamingId, draftTitle);
    setRenamingId(null);
    setDraftTitle("");
  }

  async function onDelete(s: ChatSession) {
    if (!confirm(`Delete chat "${s.title}"? This cannot be undone.`)) return;
    const wasActive = s.id === activeSessionId;
    await remove(s.id);
    if (wasActive) {
      const next = visible.find((c) => c.id !== s.id);
      if (next) switchTo(next.id);
      else newSessionForPath(topologyPath);
    }
  }

  function onPickSession(id: string) {
    switchTo(id);
    setOpen(false);
  }

  function onNewClick() {
    newSessionForPath(topologyPath);
    setOpen(false);
  }

  const title = activeSession?.title ?? "New chat";

  return (
    <div className="chat-menu" ref={rootRef}>
      <div className="chat-header">
        <span className="chat-header-title" title={title}>
          {title}
        </span>
        {stats}
        <button
          className={`chat-icon-button ${open ? "active" : ""}`}
          onClick={() => setOpen((v) => !v)}
          title="Browse chats"
          aria-label="Browse chats"
        >
          🕘
        </button>
        <button
          className="chat-icon-button"
          onClick={onNewClick}
          title="New chat"
          aria-label="New chat"
        >
          ＋
        </button>
      </div>
      {open && (
        <div className="chat-menu-popover" role="menu">
          {visible.length === 0 && (
            <div className="chat-menu-empty">No chats yet for this file.</div>
          )}
          {visible.map((s) => {
            const isActive = s.id === activeSessionId;
            const isRenaming = renamingId === s.id;
            return (
              <div
                key={s.id}
                className={`chat-menu-row${isActive ? " active" : ""}`}
                onClick={() => !isRenaming && onPickSession(s.id)}
              >
                {isRenaming ? (
                  <input
                    autoFocus
                    className="chat-menu-rename"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      else if (e.key === "Escape") {
                        e.stopPropagation();
                        setRenamingId(null);
                        setDraftTitle("");
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="chat-menu-title" title={s.title}>
                    {s.title}
                  </span>
                )}
                <SessionCost session={s} />
                <span className="chat-menu-time">{formatTime(s.updatedAt)}</span>
                <button
                  className="chat-menu-action"
                  onClick={(e) => {
                    e.stopPropagation();
                    startRename(s);
                  }}
                  title="Rename"
                >
                  ✎
                </button>
                <button
                  className="chat-menu-action"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onDelete(s);
                  }}
                  title="Delete"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

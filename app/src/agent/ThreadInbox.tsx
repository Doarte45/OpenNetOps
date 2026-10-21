import { useMemo, useState } from "react";
import { MOD } from "../editor/shortcuts";
import { useChatSessions, type ChatSession } from "./chatSessionStore";
import { buildInbox, isSettled, topologyLabel, useThreadActivity, type LivePhase } from "./threads";

interface Props {
  /** Topology open on the canvas; its group is listed first. */
  topologyPath: string | null;
  /** Open a thread. App switches topology first when the thread belongs to
   *  another file. */
  onOpenThread(session: ChatSession): void;
  /** Start a new thread on the current topology. */
  onNewThread(): void;
  /** Hide the sidebar. */
  onCollapse(): void;
}

/** Compact age like the coding-agent inboxes: "now", "4m", "3h", "2d". */
function age(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

const PHASE_LABEL: Record<LivePhase, string> = {
  working: "Working",
  approval: "Needs approval",
};

function ThreadRow({
  session,
  active,
  phase,
  showTopology = false,
  onOpen,
  onDelete,
}: {
  session: ChatSession;
  active: boolean;
  phase: LivePhase | null;
  /** Settled rows mix topologies, so they name theirs. */
  showTopology?: boolean;
  onOpen(): void;
  onDelete(): void;
}) {
  const setSettled = useChatSessions((s) => s.setSettled);
  const rename = useChatSessions((s) => s.rename);
  const [draft, setDraft] = useState<string | null>(null);
  const settled = isSettled(session);

  function commitRename() {
    if (draft !== null) rename(session.id, draft);
    setDraft(null);
  }

  return (
    <div
      className={`thread-row${active ? " active" : ""}${settled ? " settled" : ""}`}
      onClick={() => draft === null && onOpen()}
      onDoubleClick={() => setDraft(session.title)}
      title={`${session.title} — double-click to rename`}
    >
      <span className={`thread-dot${phase ? ` ${phase}` : ""}`} aria-hidden="true" />
      <span className="thread-title">
        {draft !== null ? (
          <input
            autoFocus
            className="thread-rename"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              else if (e.key === "Escape") {
                e.stopPropagation();
                setDraft(null);
              }
            }}
          />
        ) : (
          <span className="thread-title-text">{session.title}</span>
        )}
        {showTopology && <span className="thread-topo">{topologyLabel(session.topologyPath)}</span>}
      </span>
      {phase ? (
        <span className={`thread-phase ${phase}`}>{PHASE_LABEL[phase]}</span>
      ) : (
        <span className="thread-age">{age(settled ? session.settledAt ?? session.updatedAt : session.updatedAt)}</span>
      )}
      {session.messages.length > 0 && !phase && (
        <button
          className="thread-action"
          title={settled ? "Reopen thread" : "Settle thread"}
          aria-label={settled ? "Reopen thread" : "Settle thread"}
          onClick={(e) => {
            e.stopPropagation();
            setSettled(session.id, !settled);
          }}
        >
          {settled ? "↺" : "✓"}
        </button>
      )}
      {!phase && (
        <button
          className="thread-action delete"
          title="Delete thread"
          aria-label="Delete thread"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

export function ThreadInbox({ topologyPath, onOpenThread, onNewThread, onCollapse }: Props) {
  const sessions = useChatSessions((s) => s.sessions);
  const activeSessionId = useChatSessions((s) => s.activeSessionId);
  const remove = useChatSessions((s) => s.remove);
  const switchTo = useChatSessions((s) => s.switchTo);
  const newSessionForPath = useChatSessions((s) => s.newSessionForPath);
  const live = useThreadActivity((s) => s.live);
  const [settledOpen, setSettledOpen] = useState<boolean>(
    () => localStorage.getItem("opennetops.settledOpen") === "true",
  );

  const inbox = useMemo(
    () => buildInbox(sessions, topologyPath, activeSessionId),
    [sessions, topologyPath, activeSessionId],
  );

  const phaseOf = (s: ChatSession) => (live?.sessionId === s.id ? live.phase : null);
  const needsYou = live?.phase === "approval" ? 1 : 0;

  async function onDelete(s: ChatSession) {
    if (!confirm(`Delete thread "${s.title}"? This cannot be undone.`)) return;
    const wasActive = s.id === activeSessionId;
    await remove(s.id);
    if (!wasActive) return;
    // Stay on the open topology: fall back to its newest open thread.
    const next = buildInbox(useChatSessions.getState().sessions, topologyPath, null).groups.find(
      (g) => g.current,
    )?.threads[0];
    if (next) switchTo(next.id);
    else newSessionForPath(topologyPath);
  }

  function toggleSettled() {
    const next = !settledOpen;
    setSettledOpen(next);
    localStorage.setItem("opennetops.settledOpen", String(next));
  }

  return (
    <div className="thread-inbox">
      <div className="thread-inbox-header">
        <span>Threads</span>
        {needsYou > 0 && <span className="thread-badge" title="Threads waiting on you">{needsYou}</span>}
        <button className="chat-icon-button" onClick={onNewThread} title="New thread" aria-label="New thread">
          ＋
        </button>
        <button
          className="chat-icon-button"
          onClick={onCollapse}
          title={`Hide threads (${MOD}+B)`}
          aria-label="Hide threads"
        >
          «
        </button>
      </div>
      <div className="thread-inbox-scroll">
        {inbox.groups.map((g) => (
          <div key={g.topologyPath ?? "(unsaved)"} className={`thread-group${g.current ? " current" : ""}`}>
            <div className="thread-group-label" title={g.topologyPath ?? "Not saved yet"}>
              <span className="thread-group-icon" aria-hidden="true">
                {g.label.slice(0, 2).toUpperCase()}
              </span>
              <span className="thread-group-name">{g.label}</span>
            </div>
            {g.threads.length === 0 && <div className="thread-empty">No open threads</div>}
            {g.threads.map((s) => (
              <ThreadRow
                key={s.id}
                session={s}
                active={s.id === activeSessionId}
                phase={phaseOf(s)}
                onOpen={() => onOpenThread(s)}
                onDelete={() => void onDelete(s)}
              />
            ))}
          </div>
        ))}
        {inbox.settled.length > 0 && (
          <div className="thread-settled">
            <button className="thread-settled-toggle" onClick={toggleSettled} aria-expanded={settledOpen}>
              <span>Settled</span>
              <span className="thread-settled-rule" />
              <span className="thread-age">{inbox.settled.length}</span>
              <span aria-hidden="true">{settledOpen ? "▾" : "▸"}</span>
            </button>
            {settledOpen &&
              inbox.settled.map((s) => (
                <ThreadRow
                  key={s.id}
                  session={s}
                  active={s.id === activeSessionId}
                  phase={phaseOf(s)}
                  showTopology
                  onOpen={() => onOpenThread(s)}
                  onDelete={() => void onDelete(s)}
                />
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

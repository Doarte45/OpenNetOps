import { useMemo, useState, type ReactNode } from "react";
import autoAnimate from "@formkit/auto-animate";
import { harnessOf, useChatSessions, type ChatSession } from "./chatSessionStore";
import type { AgentHarness } from "../types/api";
import { IconCheck, IconChevronRight, IconFolder } from "../ui/icons";
import { buildInbox, isSettled, topologyLabel, useThreadActivity, type LivePhase } from "./threads";

interface Props {
  /** Topology open on the canvas; its group is listed first. */
  topologyPath: string | null;
  /** Open a thread. App switches topology first when the thread belongs to
   *  another file. */
  onOpenThread(session: ChatSession): void;
  /** Panel title row (owned by the side panel, with the new-thread action). */
  header: ReactNode;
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

/** Rows slide in, out and between positions, so a thread you settle or that
 *  moves to the top is easy to follow. A module-level function so React calls
 *  it once per element rather than on every render. Honors reduced motion. */
function animateList(el: HTMLElement | null) {
  if (el) autoAnimate(el, { duration: 160, easing: "ease-out" });
}

/** Which harness a thread runs on, fixed once it has messages. */
const HARNESS_BADGE: Record<AgentHarness, { short: string; title: string }> = {
  claude: { short: "CC", title: "Claude Code" },
  pi: { short: "OR", title: "OpenRouter (pi agent)" },
};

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
  const harness = harnessOf(session);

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
      <span
        className={`thread-harness ${harness}`}
        title={HARNESS_BADGE[harness].title}
        aria-label={HARNESS_BADGE[harness].title}
      >
        {HARNESS_BADGE[harness].short}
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

export function ThreadInbox({ topologyPath, onOpenThread, header }: Props) {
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

  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("opennetops.collapsedGroups") ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  function toggleGroup(path: string | null) {
    const key = path ?? "";
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      localStorage.setItem("opennetops.collapsedGroups", JSON.stringify([...next]));
      return next;
    });
  }

  function toggleSettled() {
    const next = !settledOpen;
    setSettledOpen(next);
    localStorage.setItem("opennetops.settledOpen", String(next));
  }

  return (
    <div className="side-panel thread-inbox">
      {header}
      <div ref={animateList} className="side-panel-body thread-inbox-scroll">
        {inbox.groups.map((g) => (
          <div
            key={g.topologyPath ?? "(unsaved)"}
            ref={animateList}
            className={`thread-group${g.current ? " current" : ""}`}>
            <button
              className="thread-group-label"
              title={g.topologyPath ?? "Not saved yet"}
              onClick={() => toggleGroup(g.topologyPath)}
              aria-expanded={!collapsed.has(g.topologyPath ?? "")}
            >
              <span
                className={`thread-group-chevron${collapsed.has(g.topologyPath ?? "") ? "" : " open"}`}
                aria-hidden="true"
              >
                <IconChevronRight size={10} />
              </span>
              <span className="thread-group-icon" aria-hidden="true">
                <IconFolder size={13} />
              </span>
              <span className="thread-group-name">{g.label}</span>
              {g.threads.length > 0 && <span className="thread-group-count">{g.threads.length}</span>}
            </button>
            {!collapsed.has(g.topologyPath ?? "") && g.threads.length === 0 && (
              <div className="thread-empty">No open threads</div>
            )}
            {!collapsed.has(g.topologyPath ?? "") && g.threads.map((s) => (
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
          <div ref={animateList} className="thread-settled">
            <button className="thread-group-label thread-settled-toggle" onClick={toggleSettled} aria-expanded={settledOpen}>
              <span className={`thread-group-chevron${settledOpen ? " open" : ""}`} aria-hidden="true">
                <IconChevronRight size={10} />
              </span>
              <span className="thread-group-icon" aria-hidden="true">
                <IconCheck size={13} />
              </span>
              <span className="thread-group-name">Done</span>
              <span className="thread-group-count">{inbox.settled.length}</span>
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

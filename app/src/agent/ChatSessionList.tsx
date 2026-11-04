import { useState, type ReactNode } from "react";
import { useChatSessions } from "./chatSessionStore";
import { IconCheck } from "../ui/icons";

interface Props {
  /** Open topology file path. Unused here now that browsing lives in the
   *  thread inbox; kept so ChatPanel's call site is unchanged. */
  topologyPath: string | null;
  /** Readouts for the active chat (spend, context use), shown in the header
   *  between the title and the buttons. */
  stats?: ReactNode;
}

/** Header of the agent panel for the active thread: its title (double-click
 *  to rename), spend/context readouts, and the settle toggle. Creating,
 *  switching and deleting threads happen in the thread inbox. */
export function ChatSessionList({ stats }: Props) {
  const activeSession = useChatSessions(
    (s) => s.sessions.find((c) => c.id === s.activeSessionId) ?? null,
  );
  const rename = useChatSessions((s) => s.rename);
  const setSettled = useChatSessions((s) => s.setSettled);
  const [draftTitle, setDraftTitle] = useState<string | null>(null);

  const title = activeSession?.title ?? "New chat";
  const settled = activeSession?.status === "settled";

  function commitRename() {
    if (activeSession && draftTitle !== null) rename(activeSession.id, draftTitle);
    setDraftTitle(null);
  }

  return (
    <div className="chat-menu">
      <div className="chat-header">
        <div className="chat-header-main">
        {draftTitle !== null ? (
          <input
            autoFocus
            className="chat-menu-rename"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              else if (e.key === "Escape") setDraftTitle(null);
            }}
          />
        ) : (
          <span
            className="chat-header-title"
            title={`${title} — double-click to rename`}
            onDoubleClick={() => activeSession && setDraftTitle(activeSession.title)}
          >
            {title}
          </span>
        )}
          {stats}
        </div>
        {activeSession && activeSession.messages.length > 0 && (
          <button
            className={`chat-settle-button${settled ? " settled" : ""}`}
            onClick={() => setSettled(activeSession.id, !settled)}
            title={
              settled ? "Done — click to reopen this thread" : "Mark done — moves this thread to Done in the inbox"
            }
            aria-label={settled ? "Reopen thread" : "Mark thread done"}
            aria-pressed={settled}
          >
            <IconCheck size={12} />
            {settled ? "Done" : "Mark done"}
          </button>
        )}
      </div>
    </div>
  );
}

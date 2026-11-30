// How transcript messages render in the chat panel.
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import { Markdown } from "./Markdown";
import { isSummaryMessage, summaryText } from "./compaction";
import { QUICK_ACTION_ID_PREFIX } from "./quickActions";
import { imageSrc, isImageBlock } from "./imageAttachments";
import { isRejected } from "./tools";
import { runErrorNotice } from "./runRecovery";
import { IconCopy } from "../ui/icons";
import {
  RejectedBubble,
  textOf,
  ToolCard,
  ToolResultBubble,
  type StoredMessage,
  type ToolBodyRenderer,
  type ToolResults,
} from "./ToolCard";

export type AgentStatus =
  | { phase: "compacting" }
  | { phase: "thinking" }
  | { phase: "writing" }
  | { phase: "tool"; toolName: string };

/** Human label for the status bubble. Tool phases reuse the `label` each tool
 *  already declares in tools.ts rather than duplicating a name map here. */
export function statusLabel(
  status: AgentStatus,
  tools: Pick<AgentTool, "name" | "label">[],
): string {
  if (status.phase === "compacting") return "Summarizing earlier conversation…";
  if (status.phase === "thinking") return "Thinking…";
  if (status.phase === "writing") return "Writing response…";
  const tool = tools.find((t) => t.name === status.toolName);
  return `${tool?.label ?? status.toolName}…`;
}

export function StatusBubble({
  status,
  tools,
  elapsed,
}: {
  status: AgentStatus;
  tools: Pick<AgentTool, "name" | "label">[];
  elapsed: number;
}) {
  return (
    <div className="msg assistant status" role="status" aria-live="polite">
      <span className="status-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {statusLabel(status, tools)}
      {elapsed >= 1 && <span className="status-elapsed">{elapsed}s</span>}
    </div>
  );
}

/** `enter` plays the arrival animation — only for messages that arrive live,
 *  not for a transcript being opened. */
export function renderMessage(
  m: StoredMessage,
  idx: number,
  onOpenImage: (image: ImageContent) => void,
  enter = false,
  results: ToolResults = new Map(),
  renderToolBody?: ToolBodyRenderer,
): React.ReactNode[] {
  const role = m.role as string | undefined;
  if (!role) return [];
  const enterCls = enter ? " enter" : "";

  if (isSummaryMessage(m)) {
    return [
      <div key={`${idx}-summary`} className={`msg compaction${enterCls}`}>
        <details>
          <summary>
            Earlier conversation summarized · {m.compaction.replaced} message
            {m.compaction.replaced === 1 ? "" : "s"}
          </summary>
          <Markdown text={summaryText(m)} />
        </details>
      </div>,
    ];
  }

  if (role === "user") {
    const text = textOf(m.content, "");
    const images = ((m.content ?? []) as unknown[]).filter(isImageBlock);
    return [
      <div key={`${idx}-u`} className={`msg user${enterCls}`}>
        {text}
        {images.length > 0 && (
          <div className="msg-images">
            {images.map((image, i) => (
              <button
                key={i}
                className="msg-image"
                onClick={() => onOpenImage(image)}
                title="View full size"
              >
                <img src={imageSrc(image)} alt={`Attached image ${i + 1}`} />
              </button>
            ))}
          </div>
        )}
      </div>,
    ];
  }

  if (role === "assistant") {
    const out: React.ReactNode[] = [];
    let textBuffer = "";
    // Text segments are keyed by where they start, so a streaming segment
    // keeps its element (and doesn't replay its entrance) once a tool call
    // follows it.
    let textStart = 0;
    const flushText = () => {
      if (textBuffer.trim()) {
        const copyText = textBuffer;
        out.push(
          <div key={`${idx}-a-text-${textStart}`} className={`msg assistant${enterCls}`}>
            <button
              className="msg-copy"
              title="Copy message"
              aria-label="Copy message"
              onClick={() => void navigator.clipboard.writeText(copyText)}
            >
              <IconCopy size={13} />
            </button>
            <Markdown text={textBuffer} />
          </div>,
        );
      }
      textBuffer = "";
    };
    const contents = m.content ?? [];
    contents.forEach((c, i) => {
      if (c.type === "text") {
        if (!textBuffer) textStart = i;
        textBuffer += c.text ?? "";
      } else if (c.type === "toolCall") {
        flushText();
        out.push(
          <ToolCard
            key={`${idx}-tc-${i}`}
            name={c.name ?? "tool"}
            args={c.arguments}
            result={c.id ? results.get(c.id) : undefined}
            enter={enter}
            expanded={typeof c.id === "string" && c.id.startsWith(QUICK_ACTION_ID_PREFIX)}
            stopped={m.stopReason === "aborted" || m.stopReason === "error"}
            renderBody={renderToolBody}
          />,
        );
      }
    });
    flushText();
    // pi ends a run on a provider error with this reply; say why it stopped.
    // (A user Stop is "aborted" and says nothing.)
    const failure = runErrorNotice(m);
    if (failure) {
      out.push(
        <div key={`${idx}-a-error`} className={`msg error${enterCls}`} role="alert">
          <strong>{failure.title}</strong> {failure.text}
        </div>,
      );
    }
    return out;
  }

  if (role === "toolResult") {
    // Shown inside its call's card.
    if (m.toolCallId && results.get(m.toolCallId) === m) return [];
    // A rejection ends the run with no closing assistant message (see
    // finishTurn in agent.ts), so the bubble itself has to say so.
    if (isRejected(m.details)) {
      return [<RejectedBubble key={`${idx}-tr`} name={m.toolName ?? "tool"} content={m.content ?? []} enter={enter} />];
    }
    return [
      <ToolResultBubble
        key={`${idx}-tr`}
        name={m.toolName ?? "tool"}
        content={m.content ?? []}
        details={m.details}
        isError={m.isError === true}
        enter={enter}
      />,
    ];
  }

  return [];
}

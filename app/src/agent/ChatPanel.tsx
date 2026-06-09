import { useEffect, useRef, useState } from "react";
import type { Agent } from "@earendil-works/pi-agent-core";
import { ApprovalBubble } from "./ApprovalModal";
import { ChatSessionList } from "./ChatSessionList";
import { ModelSelector } from "./ModelSelector";
import type { ApprovalDecision, ApprovalRequest } from "./tools";

interface Props {
  agent: Agent;
  disabled?: boolean;
  pendingApproval: { request: ApprovalRequest; resolve(d: ApprovalDecision): void } | null;
  /** Topology file path of the currently open document; the session list
   *  filters by this. Null when the project is unsaved. */
  topologyPath: string | null;
  /** Bumped by parent whenever something writes to agent.state.messages
   *  outside of a normal LLM turn (e.g. canvas quick actions). Forces this
   *  component to re-render so it picks up the new transcript. */
  transcriptTick?: number;
  /** Open the model manager modal (owned by App). */
  onManageModels(): void;
}

/** Build a one-line summary of a tool call's args for the chip — domain-aware
 *  so the common case (run_commands) shows something useful at a glance. */
function summarizeToolArgs(name: string, args: unknown): string | null {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  if (name === "run_commands" && Array.isArray(a.batches)) {
    const n = a.batches.length;
    const first = a.batches[0] as Record<string, unknown> | undefined;
    const mode = first?.mode as string | undefined;
    if (n === 1 && first) {
      const device = first.device as string | undefined;
      const cmds = (first.commands as string[] | undefined) ?? [];
      return `${mode ?? "show"} on ${device ?? "?"} (${cmds.length} cmd${cmds.length === 1 ? "" : "s"})`;
    }
    return `${n} batches in parallel${mode === "config" ? " (config)" : ""}`;
  }
  if (name === "list_devices") return null;
  // Generic fallback: list keys.
  const keys = Object.keys(a);
  return keys.length === 0 ? null : keys.join(", ");
}

function ToolCallBubble({ name, args }: { name: string; args: unknown }) {
  const summary = summarizeToolArgs(name, args);
  const hasArgs = Boolean(
    args && typeof args === "object" && Object.keys(args as object).length > 0,
  );
  const pretty =
    typeof args === "string" ? args : JSON.stringify(args, null, 2);
  return (
    <div className="msg toolcall">
      <span className="pill">
        <span className="verb">called</span>
        <span>{name}</span>
        {summary && (
          <>
            <span className="arrow">·</span>
            <span style={{ color: "#c9d1d9" }}>{summary}</span>
          </>
        )}
      </span>
      {hasArgs && (
        <details>
          <summary>args</summary>
          <pre>{pretty}</pre>
        </details>
      )}
    </div>
  );
}

function ToolResultBubble({ name, content }: { name: string; content: any[] }) {
  const text = content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  const lineCount = text.split("\n").length;
  const long = lineCount > 12;
  return (
    <div className="msg toolresult">
      <span className="pill">
        <span className="verb">result</span>
        <span>{name}</span>
        <span style={{ color: "#6e7681" }}>·</span>
        <span style={{ color: "#c9d1d9" }}>{lineCount} line{lineCount === 1 ? "" : "s"}</span>
      </span>
      {long ? (
        <details open>
          <summary>output</summary>
          <pre>{text}</pre>
        </details>
      ) : (
        <pre>{text}</pre>
      )}
    </div>
  );
}

function renderMessage(m: any, idx: number): React.ReactNode[] {
  const role = m.role as string | undefined;
  if (!role) return [];

  if (role === "user") {
    const text = (m.content ?? [])
      .filter((c: any) => c.type === "text")
      .map((c: any) => c.text)
      .join("");
    return [
      <div key={`${idx}-u`} className="msg user">
        <div className="header">you</div>
        {text}
      </div>,
    ];
  }

  if (role === "assistant") {
    const out: React.ReactNode[] = [];
    let textBuffer = "";
    const contents = (m.content ?? []) as any[];
    contents.forEach((c, i) => {
      if (c.type === "text") {
        textBuffer += c.text;
      } else if (c.type === "toolCall") {
        if (textBuffer.trim()) {
          out.push(
            <div key={`${idx}-a-text-${i}`} className="msg assistant">
              <div className="header">assistant</div>
              {textBuffer}
            </div>,
          );
          textBuffer = "";
        }
        out.push(<ToolCallBubble key={`${idx}-tc-${i}`} name={c.name} args={c.arguments} />);
      }
    });
    if (textBuffer.trim()) {
      out.push(
        <div key={`${idx}-a-text-end`} className="msg assistant">
          <div className="header">assistant</div>
          {textBuffer}
        </div>,
      );
    }
    return out;
  }

  if (role === "toolResult") {
    return [
      <ToolResultBubble
        key={`${idx}-tr`}
        name={m.toolName ?? "tool"}
        content={m.content ?? []}
      />,
    ];
  }

  return [];
}

export function ChatPanel({
  agent,
  disabled,
  pendingApproval,
  topologyPath,
  transcriptTick: _transcriptTick,
  onManageModels,
}: Props) {
  const [, setTick] = useState(0);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const unsubscribe = agent.subscribe(() => {
      setTick((n) => n + 1);
    });
    return unsubscribe;
  }, [agent]);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  });

  async function send() {
    const text = input.trim();
    if (!text || running) return;
    setInput("");
    setRunning(true);
    setError(null);
    try {
      await agent.prompt(text);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  const messages = agent.state.messages ?? [];

  return (
    <div className="chat">
      <ChatSessionList topologyPath={topologyPath} />
      <ModelSelector onManage={onManageModels} />
      <div ref={transcriptRef} className="transcript">
        {messages.length === 0 && (
          <div className="msg assistant">
            <div className="header">assistant</div>
            Load a topology and ask me to inspect or change a device. Try
            something like "show me the routing table on Branch1" or "what
            devices do I have?"
          </div>
        )}
        {messages.flatMap((m: any, i: number) => renderMessage(m, i))}
        {pendingApproval && (
          <ApprovalBubble
            request={pendingApproval.request}
            onDecide={pendingApproval.resolve}
          />
        )}
        {error && (
          <div className="msg tool">
            <div className="header">error</div>
            {error}
          </div>
        )}
      </div>
      <div className="composer">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={disabled ? "Unlock credentials to start..." : "Ask the agent..."}
          disabled={disabled || running}
        />
        <button onClick={send} disabled={disabled || running || !input.trim()}>
          {running ? "…" : "Send"}
        </button>
      </div>
    </div>
  );
}

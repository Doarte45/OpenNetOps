import { useEffect, useMemo, useRef, useState } from "react";
import type { Agent, AgentEvent, AgentTool } from "@earendil-works/pi-agent-core";
import { ApprovalBubble } from "./ApprovalModal";
import { ChatSessionList } from "./ChatSessionList";
import { Markdown } from "./Markdown";
import { useChatSessions } from "./chatSessionStore";
import {
  filterCommands,
  LEVEL_LABEL,
  type SlashCommand,
} from "./chatCommands";
import { ModelPicker } from "./ModelPicker";
import {
  effectiveThinkingLevel,
  labelFor,
  reasoningSupport,
  type ThinkingLevel,
} from "./models";
import { useCatalogInfo, useModels } from "./modelStore";
import type { ApprovalDecision, ApprovalRequest } from "./tools";

interface Props {
  agent: Agent;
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

/** What the agent is busy with right now, derived from the AgentEvent stream. */
export type AgentStatus =
  | { phase: "thinking" }
  | { phase: "writing" }
  | { phase: "tool"; toolName: string };

/** Human label for the status bubble. Tool phases reuse the `label` each tool
 *  already declares in tools.ts rather than duplicating a name map here. */
export function statusLabel(
  status: AgentStatus,
  tools: AgentTool<any>[],
): string {
  if (status.phase === "thinking") return "Thinking…";
  if (status.phase === "writing") return "Writing response…";
  const tool = tools.find((t) => t.name === status.toolName);
  return `${tool?.label ?? status.toolName}…`;
}

function StatusBubble({
  status,
  tools,
  elapsed,
}: {
  status: AgentStatus;
  tools: AgentTool<any>[];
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
              <Markdown text={textBuffer} />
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
          <Markdown text={textBuffer} />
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
  pendingApproval,
  topologyPath,
  transcriptTick: _transcriptTick,
  onManageModels,
}: Props) {
  const [, setTick] = useState(0);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Live "what is the agent doing" state, fed by agent.subscribe below. Null
  // whenever no turn is in flight.
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);
  // Set when the user presses Stop, so the resulting rejection isn't surfaced
  // as an error bubble.
  const abortedRef = useRef(false);

  // Slash-command menu state. The menu opens when the composer holds a single
  // "/"-prefixed token with no whitespace; `submenu` switches the menu to an
  // inline value picker for /reasoning. (/model opens the model chip's picker.)
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [submenu, setSubmenu] = useState<null | "reasoning">(null);
  // Popover opened from the model / reasoning chips under the composer.
  const [picker, setPicker] = useState<null | "model" | "reasoning">(null);
  const barRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const selectedModel = useModels((s) => s.selectedModel);
  const thinkingLevel = useModels((s) => s.thinkingLevel);
  const selectedInfo = useCatalogInfo(selectedModel.id);
  // Reasoning levels this model accepts; the stored preference is clamped to
  // them, so `activeModel.level` is what the next turn actually sends.
  const reasoning = reasoningSupport(selectedModel, selectedInfo);
  const activeModel = {
    name: labelFor(selectedModel, selectedInfo),
    reasoning: reasoning.levels.length > 0,
    level: effectiveThinkingLevel(thinkingLevel, reasoning),
  };

  const commandMatches = useMemo(() => filterCommands(query), [query]);

  useEffect(() => {
    const unsubscribe = agent.subscribe((event: AgentEvent) => {
      setTick((n) => n + 1);
      switch (event.type) {
        case "agent_start":
          setStartedAt(Date.now());
          setElapsed(0);
          setStatus({ phase: "thinking" });
          break;
        case "turn_start":
          setStatus({ phase: "thinking" });
          break;
        case "message_update": {
          // Only flip to "writing" once actual prose starts arriving —
          // reasoning-only deltas keep it on "thinking".
          const content = (event.message as any)?.content;
          const hasText =
            Array.isArray(content) &&
            content.some((c: any) => c.type === "text" && c.text?.trim());
          if (hasText) setStatus({ phase: "writing" });
          break;
        }
        case "tool_execution_start":
          setStatus({ phase: "tool", toolName: event.toolName });
          break;
        case "tool_execution_end":
          setStatus({ phase: "thinking" });
          break;
        case "agent_end":
          setStatus(null);
          setStartedAt(null);
          break;
      }
    });
    return unsubscribe;
  }, [agent]);

  // Elapsed-seconds counter. Kept off the render tick (which fires per token)
  // so it ticks exactly once a second.
  useEffect(() => {
    if (startedAt === null) {
      setElapsed(0);
      return;
    }
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  });

  // Keep the keyboard-highlighted menu row visible as the selection moves
  // past the popover's scroll edge.
  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, submenu, menuOpen]);

  // Close the chip popover on any click outside the chip bar (the popover
  // lives inside it, so clicks within the picker don't count).
  useEffect(() => {
    if (!picker) return;
    function onMouseDown(e: MouseEvent) {
      if (!barRef.current?.contains(e.target as Node)) setPicker(null);
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [picker]);

  function closePicker() {
    setPicker(null);
    textareaRef.current?.focus();
  }

  function closeMenu() {
    setMenuOpen(false);
    setSubmenu(null);
    setActiveIndex(0);
  }

  function clearInputAndMenu() {
    setInput("");
    closeMenu();
  }

  async function send() {
    const text = input.trim();
    if (!text || running) return;
    setInput("");
    closeMenu();
    setRunning(true);
    setError(null);
    abortedRef.current = false;
    try {
      await agent.prompt(text);
    } catch (e) {
      // A user-initiated Stop rejects too; that isn't an error worth showing.
      if (!abortedRef.current) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setRunning(false);
      setStatus(null);
      setStartedAt(null);
    }
  }

  function stop() {
    abortedRef.current = true;
    agent.abort();
  }

  function onInputChange(value: string) {
    setInput(value);
    // Open the menu only when the whole input is a command-shaped token: a
    // leading slash with no whitespace. This keeps normal prose (and any "/"
    // typed mid-sentence) from triggering it.
    if (/^\/\S*$/.test(value)) {
      setMenuOpen(true);
      setSubmenu(null);
      setActiveIndex(0);
      setQuery(value.slice(1));
    } else {
      closeMenu();
    }
  }

  function runCommand(cmd: SlashCommand) {
    switch (cmd.kind) {
      case "model":
        clearInputAndMenu();
        setPicker("model");
        break;
      case "reasoning":
        setSubmenu("reasoning");
        setActiveIndex(0);
        break;
      case "manage":
        clearInputAndMenu();
        onManageModels();
        break;
      case "new":
        useChatSessions.getState().newSessionForPath(topologyPath);
        clearInputAndMenu();
        break;
    }
  }

  function pickReasoning(level: ThinkingLevel) {
    if (!activeModel.reasoning) return;
    useModels.getState().setThinkingLevel(level);
    clearInputAndMenu();
    if (picker) closePicker();
  }

  /** Number of selectable rows in whichever menu view is showing. */
  function menuLength(): number {
    if (submenu === "reasoning") return reasoning.levels.length;
    return commandMatches.length;
  }

  function selectActive() {
    if (submenu === "reasoning") {
      const lvl = reasoning.levels[activeIndex];
      if (lvl) pickReasoning(lvl);
    } else {
      const cmd = commandMatches[activeIndex];
      if (cmd) runCommand(cmd);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (menuOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        const n = menuLength();
        if (n > 0) setActiveIndex((i) => (i + 1) % n);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        const n = menuLength();
        if (n > 0) setActiveIndex((i) => (i - 1 + n) % n);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectActive();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  const messages = agent.state.messages ?? [];
  const streamingMessage = agent.state.streamingMessage as any;

  return (
    <div className="chat">
      <ChatSessionList topologyPath={topologyPath} />
      <div ref={transcriptRef} className="transcript">
        {messages.length === 0 && (
          <div className="msg assistant">
            <div className="header">assistant</div>
            Load a topology and ask me to inspect or change a device. Try
            something like "show me the routing table on Branch1" or "what
            devices do I have?" Type <code>/</code> for commands like{" "}
            <code>/model</code> and <code>/reasoning</code>.
          </div>
        )}
        {messages.flatMap((m: any, i: number) => renderMessage(m, i))}
        {/* Partial assistant message for the in-flight turn. The agent clears
            streamingMessage and pushes the final message in the same step, so
            this never double-renders the completed message. */}
        {streamingMessage && renderMessage(streamingMessage, -1)}
        {status && !pendingApproval && (
          <StatusBubble
            status={status}
            tools={agent.state.tools}
            elapsed={elapsed}
          />
        )}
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
        {menuOpen && (
          <div className="slash-menu" role="menu">
            {submenu === "reasoning" ? (
              !activeModel.reasoning ? (
                <div className="slash-menu-empty">This model doesn't support reasoning</div>
              ) : (
                reasoning.levels.map((lvl, i) => (
                  <button
                    key={lvl}
                    ref={i === activeIndex ? activeItemRef : undefined}
                    className={`slash-menu-item${i === activeIndex ? " active" : ""}`}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => pickReasoning(lvl)}
                    role="menuitem"
                  >
                    <span className="slash-menu-name">
                      {lvl === activeModel.level ? "✓ " : ""}
                      {LEVEL_LABEL[lvl]}
                    </span>
                    {lvl === reasoning.defaultLevel && (
                      <span className="slash-menu-hint">model default</span>
                    )}
                  </button>
                ))
              )
            ) : commandMatches.length === 0 ? (
              <div className="slash-menu-empty">No matching commands</div>
            ) : (
              commandMatches.map((cmd, i) => (
                <button
                  key={cmd.name}
                  ref={i === activeIndex ? activeItemRef : undefined}
                  className={`slash-menu-item${i === activeIndex ? " active" : ""}`}
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => runCommand(cmd)}
                  role="menuitem"
                >
                  <span className="slash-menu-name">/{cmd.name}</span>
                  <span className="slash-menu-hint">{cmd.hint}</span>
                </button>
              ))
            )}
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Ask the agent..."
          disabled={running}
        />
        {running ? (
          <button className="stop" onClick={stop} title="Stop the current turn">
            Stop
          </button>
        ) : (
          <button onClick={send} disabled={!input.trim()}>
            Send
          </button>
        )}
      </div>
      <div className="composer-bar" ref={barRef}>
        <button
          className={`composer-chip${picker === "model" ? " open" : ""}`}
          onClick={() => setPicker((p) => (p === "model" ? null : "model"))}
          title="Change model (/model)"
        >
          <span className="composer-chip-label">{activeModel.name}</span>
          <span aria-hidden="true">▾</span>
        </button>
        {activeModel.reasoning && (
          <button
            className={`composer-chip${picker === "reasoning" ? " open" : ""}`}
            onClick={() => setPicker((p) => (p === "reasoning" ? null : "reasoning"))}
            title="Reasoning effort (/reasoning)"
          >
            <span className="composer-chip-label">{LEVEL_LABEL[activeModel.level]}</span>
            <span aria-hidden="true">▾</span>
          </button>
        )}
        {picker === "model" && (
          <div className="composer-popover">
            <ModelPicker variant="popover" onClose={closePicker} />
          </div>
        )}
        {picker === "reasoning" && activeModel.reasoning && (
          <div className="composer-popover reasoning" role="menu">
            {reasoning.levels.map((lvl) => (
              <button
                key={lvl}
                className={`chip-menu-item${lvl === activeModel.level ? " selected" : ""}`}
                onClick={() => pickReasoning(lvl)}
                role="menuitemradio"
                aria-checked={lvl === activeModel.level}
              >
                <span>
                  {lvl === activeModel.level ? "✓ " : ""}
                  {LEVEL_LABEL[lvl]}
                </span>
                {lvl === reasoning.defaultLevel && (
                  <span className="chip-menu-hint">model default</span>
                )}
              </button>
            ))}
            {!reasoning.levels.includes("off") && (
              <div className="chip-menu-note">This model always reasons.</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

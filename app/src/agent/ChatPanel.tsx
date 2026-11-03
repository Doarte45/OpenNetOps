import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent, AgentTool } from "@earendil-works/pi-agent-core";
import { isClaudeAgent, type ChatAgent } from "./agent";
import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import type { SidecarClient } from "../lib/sidecar";
import { ApprovalBubble } from "./ApprovalModal";
import { ChatSessionList } from "./ChatSessionList";
import { ChatStats } from "./ChatStats";
import { EntityLink } from "./EntityLink";
import { Markdown } from "./Markdown";
import { harnessOf, useChatSessions } from "./chatSessionStore";
import { useClaudeCli } from "./claudeCliStore";
import type { AgentHarness } from "../types/api";
import {
  compactConversation,
  contextUse,
  isSummaryMessage,
  needsCompaction,
  summaryText,
} from "./compaction";
import {
  filterCommands,
  LEVEL_LABEL,
  type SlashCommand,
} from "./chatCommands";
import {
  ACCEPTED_IMAGE_TYPES,
  buildUserMessage,
  filesFrom,
  imageSrc,
  isAcceptedImage,
  isImageBlock,
  MAX_ATTACHMENTS,
  MAX_FILE_BYTES,
  prepareImage,
} from "./imageAttachments";
import { ModelPicker } from "./ModelPicker";
import {
  effectiveThinkingLevel,
  labelFor,
  reasoningSupport,
  supportsImages,
  type ThinkingLevel,
} from "./models";
import { useCatalogInfo, useModels } from "./modelStore";
import { sessionUsage } from "./sessionUsage";
import { isRejected, type ApprovalDecision, type ApprovalRequest } from "./tools";

interface Props {
  agent: ChatAgent;
  /** For side calls that don't go through the agent (compaction). */
  sidecar: SidecarClient;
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

const HARNESSES: { id: AgentHarness; label: string; hint: string }[] = [
  { id: "claude", label: "Claude Code", hint: "your Claude login" },
  { id: "pi", label: "OpenRouter", hint: "pi agent · API key" },
];

/** Device names in a tool call as clickable chips, comma-separated. */
function DeviceChips({ names }: { names: string[] }) {
  return (
    <>
      {names.map((name, i) => (
        <span key={`${name}-${i}`}>
          {i > 0 && ", "}
          <EntityLink entity={{ kind: "device", name }} />
        </span>
      ))}
    </>
  );
}

/** Build a one-line summary of a tool call's args for the chip — domain-aware
 *  so the common case (run_commands) shows something useful at a glance, with
 *  the target devices clickable. */
function summarizeToolArgs(name: string, args: unknown): React.ReactNode {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  if (name === "run_commands" && Array.isArray(a.batches)) {
    const batches = a.batches as Record<string, unknown>[];
    const n = batches.length;
    const first = batches[0];
    const mode = first?.mode as string | undefined;
    const devices = batches
      .map((b) => b?.device)
      .filter((d): d is string => typeof d === "string" && d.length > 0);
    if (n === 1 && first) {
      const cmds = (first.commands as string[] | undefined) ?? [];
      return (
        <>
          {mode ?? "show"} on {devices.length ? <DeviceChips names={devices} /> : "?"} (
          {cmds.length} cmd{cmds.length === 1 ? "" : "s"})
        </>
      );
    }
    return (
      <>
        {n} batches in parallel{mode === "config" ? " (config)" : ""}
        {devices.length > 0 && (
          <>
            {" on "}
            <DeviceChips names={[...new Set(devices)]} />
          </>
        )}
      </>
    );
  }
  if (name === "list_devices") return null;
  // Generic fallback: list keys.
  const keys = Object.keys(a);
  return keys.length === 0 ? null : keys.join(", ");
}

function ToolCallBubble({ name, args, enter }: { name: string; args: unknown; enter?: boolean }) {
  const summary = summarizeToolArgs(name, args);
  const hasArgs = Boolean(
    args && typeof args === "object" && Object.keys(args as object).length > 0,
  );
  const pretty =
    typeof args === "string" ? args : JSON.stringify(args, null, 2);
  return (
    <div className={`msg toolcall${enter ? " enter" : ""}`}>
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

function ToolResultBubble({ name, content, enter }: { name: string; content: any[]; enter?: boolean }) {
  const text = content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  const lineCount = text.split("\n").length;
  const long = lineCount > 12;
  return (
    <div className={`msg toolresult${enter ? " enter" : ""}`}>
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

function RejectedBubble({ name, content, enter }: { name: string; content: any[]; enter?: boolean }) {
  const text = content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join(" ");
  return (
    <div className={`msg toolresult rejected${enter ? " enter" : ""}`}>
      <span className="pill">
        <span className="verb">rejected</span>
        <span>{name}</span>
      </span>
      <div className="rejected-note">{text}</div>
    </div>
  );
}

/** What the agent is busy with right now, derived from the AgentEvent stream. */
export type AgentStatus =
  | { phase: "compacting" }
  | { phase: "thinking" }
  | { phase: "writing" }
  | { phase: "tool"; toolName: string };

/** Human label for the status bubble. Tool phases reuse the `label` each tool
 *  already declares in tools.ts rather than duplicating a name map here. */
export function statusLabel(
  status: AgentStatus,
  tools: AgentTool<any>[],
): string {
  if (status.phase === "compacting") return "Summarizing earlier conversation…";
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

/** `enter` plays the arrival animation — only for messages that arrive live,
 *  not for a transcript being opened. */
function renderMessage(
  m: any,
  idx: number,
  onOpenImage: (image: ImageContent) => void,
  enter = false,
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
    const text = (m.content ?? [])
      .filter((c: any) => c.type === "text")
      .map((c: any) => c.text)
      .join("");
    const images = ((m.content ?? []) as unknown[]).filter(isImageBlock);
    return [
      <div key={`${idx}-u`} className={`msg user${enterCls}`}>
        <div className="header">you</div>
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
        out.push(
          <div key={`${idx}-a-text-${textStart}`} className={`msg assistant${enterCls}`}>
            <div className="header">assistant</div>
            <Markdown text={textBuffer} />
          </div>,
        );
      }
      textBuffer = "";
    };
    const contents = (m.content ?? []) as any[];
    contents.forEach((c, i) => {
      if (c.type === "text") {
        if (!textBuffer) textStart = i;
        textBuffer += c.text;
      } else if (c.type === "toolCall") {
        flushText();
        out.push(<ToolCallBubble key={`${idx}-tc-${i}`} name={c.name} args={c.arguments} enter={enter} />);
      }
    });
    flushText();
    return out;
  }

  if (role === "toolResult") {
    // A rejection ends the run with no closing assistant message (see
    // shouldStopAfterTurn in agent.ts), so the bubble itself has to say so.
    if (isRejected(m.details)) {
      return [<RejectedBubble key={`${idx}-tr`} name={m.toolName ?? "tool"} content={m.content ?? []} enter={enter} />];
    }
    return [
      <ToolResultBubble
        key={`${idx}-tr`}
        name={m.toolName ?? "tool"}
        content={m.content ?? []}
        enter={enter}
      />,
    ];
  }

  return [];
}

/** One-line preview of a queued message. */
function queuedLabel(m: UserMessage): string {
  const blocks = Array.isArray(m.content) ? m.content : [];
  const text = blocks.flatMap((c) => (c.type === "text" ? [c.text] : [])).join(" ").trim();
  const images = blocks.filter(isImageBlock).length;
  const imageNote = images === 0 ? "" : images === 1 ? "1 image" : `${images} images`;
  return [text, imageNote].filter(Boolean).join(" · ");
}

/** An image waiting in the composer tray. */
interface Attachment {
  id: number;
  image: ImageContent;
}

function isFileDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes("Files");
}

export function ChatPanel({
  agent,
  sidecar,
  pendingApproval,
  topologyPath,
  transcriptTick: _transcriptTick,
  onManageModels,
}: Props) {
  const [, setTick] = useState(0);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Informational line under the transcript (e.g. compaction results).
  const [notice, setNotice] = useState<string | null>(null);
  // Set while a compaction summary is being written; Stop aborts it.
  const compactAbortRef = useRef<AbortController | null>(null);
  const [compacting, setCompacting] = useState(false);
  // Messages sent while the agent is running. They're handed to
  // agent.steer() and go into the conversation after the current step; each
  // leaves this list when pi injects it. The ref mirrors the state so
  // handlers can read it synchronously.
  const [queued, setQueuedState] = useState<UserMessage[]>([]);
  const queuedRef = useRef<UserMessage[]>([]);
  function setQueued(next: UserMessage[]) {
    queuedRef.current = next;
    setQueuedState(next);
  }
  // Live "what is the agent doing" state, fed by agent.subscribe below. Null
  // whenever no turn is in flight.
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const transcriptRef = useRef<HTMLDivElement>(null);
  // Arrival-animation bookkeeping, per agent (i.e. thread): `index` is where
  // live messages start; `streamed` holds the indexes of finished assistant
  // messages that replaced a streamed partial.
  const liveFrom = useRef<{ agent: unknown; index: number; streamed: Set<number> }>({
    agent: null,
    index: 0,
    streamed: new Set(),
  });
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
  const [picker, setPicker] = useState<null | "harness" | "model" | "reasoning">(null);
  const barRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Images attached to the next message. `preparing` counts images still
  // being downscaled, so Send waits for them.
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<ImageContent | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextAttachmentId = useRef(0);

  const activeSessionId = useChatSessions((s) => s.activeSessionId);
  const harness = useChatSessions((s) =>
    harnessOf(s.sessions.find((c) => c.id === s.activeSessionId)),
  );
  const harnessLabel = HARNESSES.find((h) => h.id === harness)!.label;
  // Claude threads run the user's own Claude Code install; check for it
  // whenever one is open (or the harness menu is), so a missing CLI shows up
  // before the user types anything.
  const cli = useClaudeCli((s) => s.status);
  const cliChecking = useClaudeCli((s) => s.checking);
  const cliMissing = cli !== null && cli.state !== "ok";
  const cliBlocked = harness === "claude" && cliMissing;

  const carriedUsage = useChatSessions(
    (s) => s.sessions.find((c) => c.id === s.activeSessionId)?.carriedUsage,
  );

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
    vision: supportsImages(selectedModel, selectedInfo),
  };

  // Attached images can't go to a model that doesn't read them (pi would
  // swap them for a placeholder), so Send is blocked until the user removes
  // them or picks a vision model.
  const imagesBlocked = attachments.length > 0 && !activeModel.vision;
  // While running, sending queues the message instead (see send()).
  const canSend =
    !cliBlocked &&
    !compacting &&
    preparing === 0 &&
    !imagesBlocked &&
    (input.trim().length > 0 || attachments.length > 0);

  const commandMatches = useMemo(() => filterCommands(query), [query]);

  useEffect(() => {
    if (harness === "claude" || picker === "harness") void useClaudeCli.getState().refresh();
  }, [harness, picker === "harness"]);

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
        case "message_start":
          // A queued message is being injected into the conversation.
          if (queuedRef.current.includes(event.message as UserMessage)) {
            setQueued(queuedRef.current.filter((m) => m !== event.message));
          }
          break;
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

  // Queued messages belong to the agent (i.e. chat) they were sent to.
  useEffect(() => {
    setQueued([]);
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

  // A notice like "X can't read images" is stale once the model changes.
  useEffect(() => {
    setAttachNotice(null);
  }, [selectedModel.id]);

  useEffect(() => {
    if (!lightbox) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setLightbox(null);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [lightbox]);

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

  /** Validate, downscale and queue images from the picker, a paste or a drop. */
  async function addFiles(files: File[]) {
    if (files.length === 0) return;
    setAttachNotice(null);
    if (!activeModel.vision) {
      setAttachNotice(
        `${activeModel.name} can't read images. Pick a vision model from the model chip (/model).`,
      );
      return;
    }
    const problems: string[] = [];
    const accepted = files.filter(isAcceptedImage);
    if (accepted.length < files.length) {
      problems.push("Only PNG, JPEG, WebP and GIF images can be attached.");
    }
    const small = accepted.filter((f) => f.size <= MAX_FILE_BYTES);
    if (small.length < accepted.length) {
      problems.push(`Images must be under ${MAX_FILE_BYTES / (1024 * 1024)} MB.`);
    }
    const room = Math.max(0, MAX_ATTACHMENTS - attachments.length - preparing);
    const batch = small.slice(0, room);
    if (batch.length < small.length) {
      problems.push(`Up to ${MAX_ATTACHMENTS} images per message.`);
    }
    if (batch.length > 0) {
      setPreparing((n) => n + batch.length);
      const results = await Promise.allSettled(batch.map(prepareImage));
      setPreparing((n) => n - batch.length);
      const ready: Attachment[] = [];
      for (const r of results) {
        if (r.status === "fulfilled") ready.push({ id: nextAttachmentId.current++, image: r.value });
      }
      if (ready.length < batch.length) problems.push("Some images couldn't be read.");
      setAttachments((a) => [...a, ...ready].slice(0, MAX_ATTACHMENTS));
    }
    if (problems.length > 0) setAttachNotice(problems.join(" "));
  }

  function removeAttachment(id: number) {
    setAttachments((a) => a.filter((x) => x.id !== id));
    setAttachNotice(null);
  }

  function onPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    // Office apps put a picture of the copied text on the clipboard too; only
    // treat a paste as an attachment when there's no text to paste instead.
    if (e.clipboardData.types.includes("text/plain")) return;
    const files = filesFrom(e.clipboardData.items);
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  }

  function onDragOver(e: React.DragEvent) {
    if (!isFileDrag(e)) return;
    // Accepting the drag here also keeps Electron from navigating to the
    // dropped file.
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDragging(true);
  }

  function onDragLeave(e: React.DragEvent) {
    // dragleave also fires when moving between children; only clear the
    // highlight once the pointer leaves the panel itself.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  }

  function onDrop(e: React.DragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    setDragging(false);
    void addFiles(filesFrom(e.dataTransfer.files));
  }

  /** Summarize older messages into one, freeing context. Returns false if
   *  it was aborted with Stop. */
  async function compact(auto: boolean): Promise<boolean> {
    // Under Claude Code the model's context is its own transcript, which it
    // compacts itself when needed; /compact asks it to do so now.
    if (isClaudeAgent(agent)) {
      if (auto) return true;
      setCompacting(true);
      setError(null);
      setNotice(null);
      setStatus({ phase: "compacting" });
      setStartedAt(Date.now());
      try {
        await agent.compactNative();
        setNotice("Claude Code compacted its context. The chat history here is unchanged.");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setCompacting(false);
        setStatus(null);
        setStartedAt(null);
      }
      return true;
    }
    const sessionId = useChatSessions.getState().activeSessionId;
    const before = agent.state.messages as unknown[];
    const controller = new AbortController();
    compactAbortRef.current = controller;
    setCompacting(true);
    setError(null);
    setNotice(null);
    setStatus({ phase: "compacting" });
    setStartedAt(Date.now());
    try {
      const outcome = await compactConversation(
        sidecar,
        before,
        agent.state.model.contextWindow,
        controller.signal,
      );
      if (controller.signal.aborted) return false;
      if (!outcome.ok) {
        // An automatic attempt that finds nothing to do stays quiet.
        if (outcome.reason === "failed") {
          setNotice("Couldn't summarize the conversation. Try /compact again.");
        } else if (!auto) {
          setNotice("Nothing to summarize yet: only the latest exchange is in the chat.");
        }
        return true;
      }
      // The chat may have been switched while the summary was being written.
      if (sessionId === null || useChatSessions.getState().activeSessionId !== sessionId) return true;
      (agent.state as { messages: unknown[] }).messages = outcome.messages;
      await useChatSessions.getState().applyCompaction(sessionId, outcome.messages, outcome.carried);
      setNotice(
        auto
          ? "The chat was close to the model's context limit, so earlier messages were summarized."
          : null,
      );
      return true;
    } finally {
      compactAbortRef.current = null;
      setCompacting(false);
      setStatus(null);
      setStartedAt(null);
    }
  }

  /** Queue a message while the agent is running. */
  function queueMessage(text: string) {
    const message = buildUserMessage(
      text,
      attachments.map((a) => a.image),
    );
    agent.steer(message);
    setQueued([...queuedRef.current, message]);
    setInput("");
    setAttachments([]);
    setAttachNotice(null);
    closeMenu();
  }

  /** Take queued messages back out of the agent and put their text and
   *  images into the composer, so nothing the user typed is lost. */
  function returnQueuedToComposer() {
    agent.clearAllQueues();
    const messages = queuedRef.current;
    setQueued([]);
    if (messages.length === 0) return;
    const blocks = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
    const texts = blocks.flatMap((c) => (c.type === "text" && c.text ? [c.text] : []));
    const images = blocks.filter(isImageBlock);
    setInput((current) => [...texts, current.trim()].filter(Boolean).join("\n\n"));
    setAttachments((a) =>
      [...images.map((image) => ({ id: nextAttachmentId.current++, image })), ...a].slice(
        0,
        MAX_ATTACHMENTS,
      ),
    );
  }

  async function send() {
    const text = input.trim();
    if (!canSend) return;
    if (running) {
      queueMessage(text);
      return;
    }
    // Summarize first when this turn would otherwise risk overflowing the
    // model's window. Leaves the composer untouched if the user hits Stop.
    const use = contextUse(agent.state.messages as unknown[], agent.state.model.contextWindow);
    if (needsCompaction(use) && !(await compact(true))) return;
    const images = attachments.map((a) => a.image);
    setInput("");
    setAttachments([]);
    setAttachNotice(null);
    closeMenu();
    setRunning(true);
    setError(null);
    setNotice(null);
    abortedRef.current = false;
    try {
      await agent.prompt(buildUserMessage(text, images));
      // pi delivers queued messages after each step, but a run that ends
      // early (a rejected approval, a provider error) leaves them waiting.
      while (!abortedRef.current && agent.hasQueuedMessages()) await agent.continue();
    } catch (e) {
      // A user-initiated Stop rejects too; that isn't an error worth showing.
      if (!abortedRef.current) {
        setError(e instanceof Error ? e.message : String(e));
        returnQueuedToComposer();
      }
    } finally {
      setRunning(false);
      setStatus(null);
      setStartedAt(null);
    }
  }

  function stop() {
    if (compactAbortRef.current) {
      compactAbortRef.current.abort();
      return;
    }
    abortedRef.current = true;
    returnQueuedToComposer();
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
        clearInputAndMenu();
        if (running || compacting) {
          setNotice("Stop the current turn before starting a new chat.");
          break;
        }
        useChatSessions.getState().newSessionForPath(topologyPath);
        break;
      case "compact":
        clearInputAndMenu();
        if (!running && !compacting) void compact(false);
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
  // A thread's transcript belongs to the harness that wrote it.
  const harnessLocked = messages.length > 0 || running || compacting;
  // Messages at or past this index arrived while the thread was open and get
  // the arrival animation; the ones it opened with don't. Shrinks with
  // compaction, which rewrites the transcript in place.
  if (liveFrom.current.agent !== agent) {
    liveFrom.current = { agent, index: messages.length, streamed: new Set() };
  } else if (messages.length < liveFrom.current.index) {
    liveFrom.current.index = messages.length;
    liveFrom.current.streamed.clear();
  }
  // The in-flight partial becomes the message at the end of the transcript.
  if (agent.state.streamingMessage) liveFrom.current.streamed.add(messages.length);
  const { index: liveIndex, streamed } = liveFrom.current;
  const streamingMessage = agent.state.streamingMessage as any;
  // Read from the live transcript rather than the persisted session, which
  // is only mirrored after a debounce.
  const usage = sessionUsage(messages, carriedUsage);
  const context = contextUse(messages, agent.state.model.contextWindow);

  return (
    <div
      className={`chat${dragging ? " dragging" : ""}`}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <ChatSessionList topologyPath={topologyPath} stats={<ChatStats usage={usage} context={context} />} />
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
        {messages.flatMap((m: any, i: number) =>
          // A finished assistant message replaces its streamed partial, which
          // already animated in — don't play it twice.
          renderMessage(m, i, setLightbox, i >= liveIndex && !streamed.has(i)),
        )}
        {/* Partial assistant message for the in-flight turn. The agent clears
            streamingMessage and pushes the final message in the same step, so
            this never double-renders the completed message. */}
        {streamingMessage && renderMessage(streamingMessage, -1, setLightbox, true)}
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
          <div className="msg tool enter">
            <div className="header">error</div>
            {error}
          </div>
        )}
        {notice && <div className="msg notice enter">{notice}</div>}
      </div>
      {harness === "claude" && cli && cli.state !== "ok" && (
        <div className="composer-queue cli-banner" role="alert">
          <div className="composer-queue-head">
            <span>
              {cli.state === "missing"
                ? "Claude Code isn't installed, or OpenNetOps couldn't find it."
                : `Claude Code at ${cli.path} didn't run.`}
            </span>
            <span className="cli-banner-actions">
              <button onClick={() => void useClaudeCli.getState().refresh()} disabled={cliChecking}>
                {cliChecking ? "Checking…" : "Recheck"}
              </button>
              <button onClick={() => void useClaudeCli.getState().locate()} disabled={cliChecking}>
                Locate…
              </button>
              {cli.state === "invalid" && cli.source === "configured" && (
                <button onClick={() => void useClaudeCli.getState().useAutoDetect()} disabled={cliChecking}>
                  Auto-detect
                </button>
              )}
            </span>
          </div>
          <div className="cli-banner-detail">
            {cli.state === "missing" ? (
              <>
                Claude threads use your own install and sign-in. Install Claude Code (
                <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer">
                  setup guide
                </a>
                ), run <code>claude</code> once to sign in, then Recheck. Or start an OpenRouter
                thread instead.
              </>
            ) : (
              cli.error
            )}
          </div>
        </div>
      )}
      {harness === "claude" && cli?.state === "ok" && cli.outdated && (
        <div className="composer-queue cli-banner" role="status">
          <div className="cli-banner-detail">
            Claude Code {cli.version} is older than the version OpenNetOps is tested with. If
            something fails, update it with <code>claude update</code>.
          </div>
        </div>
      )}
      {queued.length > 0 && (
        <div className="composer-queue">
          <div className="composer-queue-head">
            <span>
              {queued.length === 1 ? "1 message" : `${queued.length} messages`} queued · sent after
              the current step
            </span>
            <button onClick={returnQueuedToComposer} title="Move queued messages back into the composer">
              Edit
            </button>
          </div>
          {queued.map((m, i) => (
            <div key={i} className="composer-queue-item">
              {queuedLabel(m)}
            </div>
          ))}
        </div>
      )}
      {(attachments.length > 0 || preparing > 0 || attachNotice) && (
        <div className="composer-attachments">
          {(attachments.length > 0 || preparing > 0) && (
            <div className="attachment-thumbs">
              {attachments.map((a) => (
                <div key={a.id} className="attachment-thumb">
                  <img
                    src={imageSrc(a.image)}
                    alt="Attached image"
                    onClick={() => setLightbox(a.image)}
                  />
                  <button
                    className="attachment-remove"
                    onClick={() => removeAttachment(a.id)}
                    title="Remove image"
                    aria-label="Remove image"
                  >
                    ×
                  </button>
                </div>
              ))}
              {Array.from({ length: preparing }, (_, i) => (
                <div
                  key={`pending-${i}`}
                  className="attachment-thumb pending"
                  aria-label="Preparing image"
                />
              ))}
            </div>
          )}
          {imagesBlocked && (
            <div className="composer-notice warn">
              {activeModel.name} can't read images. Remove them or pick a vision model.
            </div>
          )}
          {attachNotice && <div className="composer-notice">{attachNotice}</div>}
        </div>
      )}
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
          onPaste={onPaste}
          placeholder={
            running ? "Add to the conversation. It's sent after the current step." : "Ask the agent..."
          }
          disabled={compacting}
        />
        {running && (input.trim() || attachments.length > 0) && (
          <button onClick={send} disabled={!canSend} title="Sent to the agent after its current step">
            Queue
          </button>
        )}
        {running || compacting ? (
          <button className="stop" onClick={stop} title={compacting ? "Stop summarizing" : "Stop the current turn"}>
            Stop
          </button>
        ) : (
          <button onClick={send} disabled={!canSend}>
            Send
          </button>
        )}
      </div>
      <div className="composer-bar" ref={barRef}>
        <button
          className={`composer-chip${picker === "harness" ? " open" : ""}`}
          onClick={() => setPicker((p) => (p === "harness" ? null : "harness"))}
          disabled={harnessLocked}
          title={
            harnessLocked
              ? `This thread runs on ${harnessLabel}. Start a new thread to use another harness.`
              : "Agent harness for this thread"
          }
        >
          <span className="composer-chip-label">{harnessLabel}</span>
          {!harnessLocked && <span aria-hidden="true">▾</span>}
        </button>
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
        <button
          className="composer-chip attach"
          onClick={() => {
            setPicker(null);
            fileInputRef.current?.click();
          }}
          disabled={!activeModel.vision || compacting}
          title={
            activeModel.vision
              ? "Attach images (you can also paste or drop them)"
              : `${activeModel.name} can't read images`
          }
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 7.5l-5.6 5.6a3.5 3.5 0 01-5-5l6-6a2.3 2.3 0 013.3 3.3l-6 6a1.2 1.2 0 01-1.7-1.7l5.3-5.3" />
          </svg>
          <span className="composer-chip-label">Image</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES.join(",")}
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void addFiles(filesFrom(e.target.files));
            // Reset so picking the same file again still fires onChange.
            e.target.value = "";
          }}
        />
        {picker === "harness" && !harnessLocked && (
          <div className="composer-popover reasoning" role="menu">
            {HARNESSES.map((h) => (
              <button
                key={h.id}
                className={`chip-menu-item${h.id === harness ? " selected" : ""}`}
                onClick={() => {
                  if (activeSessionId) useChatSessions.getState().setHarness(activeSessionId, h.id);
                  closePicker();
                }}
                role="menuitemradio"
                aria-checked={h.id === harness}
              >
                <span>
                  {h.id === harness ? "✓ " : ""}
                  {h.label}
                </span>
                <span className="chip-menu-hint">
                  {h.id === "claude" && cliMissing
                    ? "not found"
                    : h.id === "claude" && cli?.state === "ok"
                      ? `v${cli.version}`
                      : h.hint}
                </span>
              </button>
            ))}
            <div className="chip-menu-note">Fixed once the thread has messages.</div>
          </div>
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
      {lightbox && (
        <div className="modal-overlay image-lightbox" onMouseDown={() => setLightbox(null)}>
          <img src={imageSrc(lightbox)} alt="Attached image, full size" />
        </div>
      )}
    </div>
  );
}

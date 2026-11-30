import { useEffect, useMemo, useRef, useState } from "react";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import { conversationOf, withSystemOf } from "./transcript";
import type { SidecarClient } from "../lib/sidecar";
import { ApprovalBubble } from "./ApprovalModal";
import { ChatSessionList } from "./ChatSessionList";
import { ChatStats } from "./ChatStats";
import { useChatSessions } from "./chatSessionStore";
import { compactConversation, contextUse, needsCompaction } from "./compaction";
import { filterCommands, LEVEL_LABEL, type SlashCommand } from "./chatCommands";
import { useComposerBridge } from "./composerBridge";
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
  shortModelName,
  supportsImages,
  type ThinkingLevel,
} from "./models";
import { useCatalogInfo, useModels } from "./modelStore";
import { sessionUsage } from "./sessionUsage";
import type { ApprovalDecision, ApprovalRequest } from "./tools";
import { runWithOverflowRecovery, type RecoveryCompaction } from "./runRecovery";
import { IconArrowUp, IconBrain, IconChevronDown, IconPaperclip, IconSparkle, IconStop } from "../ui/icons";
import { StatusBubble, renderMessage, type AgentStatus } from "./chatMessages";
import type { ToolBodyRenderer, ToolResults } from "./ToolCard";
import { isStateCheckDetails, StateCheckCard } from "../stateCheck/StateCheckCard";

/** check_state cards show the findings instead of raw output. */
const renderToolBody: ToolBodyRenderer = (name, result) =>
  name === "check_state" && isStateCheckDetails(result.details) ? <StateCheckCard details={result.details} /> : null;

/** Prompts offered on an empty thread. */
const SUGGESTIONS = [
  "What devices do I have?",
  "Show the routing table on every router",
  "Check reachability between all sites",
  "Draw a three-site WAN with two branches",
];

interface Props {
  agent: Agent;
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
  /** Called when the user presses Stop, before the agent is aborted, so the
   *  owner can reject a pending approval / cancel a pending unlock. Without
   *  this the tool stays parked on the prompt and the run never ends. */
  onStop(): void;
  /** Reports compaction starting/ending so the owner can hold off writes to
   *  the transcript (quick actions) that the summary would overwrite. */
  onCompactingChange?(compacting: boolean): void;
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
  onStop,
  onCompactingChange,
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
  // Mirrors `running` for handlers that read it synchronously (Stop).
  const runningRef = useRef(false);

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
  // A draft handed over from elsewhere (e.g. the State panel's "Ask the
  // agent"): put it in the composer for the user to review and send.
  const draft = useComposerBridge((s) => s.draft);
  useEffect(() => {
    if (!draft) return;
    setInput(draft.text);
    // Consumed: a chat opened later shouldn't pick it up again.
    useComposerBridge.setState({ draft: null });
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [draft]);

  // Images attached to the next message. `preparing` counts images still
  // being downscaled, so Send waits for them.
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<ImageContent | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextAttachmentId = useRef(0);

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
    !compacting &&
    preparing === 0 &&
    !imagesBlocked &&
    (input.trim().length > 0 || attachments.length > 0);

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

  // Follow new output only while the user is already at the bottom, so
  // scrolling up to read earlier output isn't yanked back on every token.
  const stickToBottomRef = useRef(true);
  function onTranscriptScroll() {
    const el = transcriptRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }
  useEffect(() => {
    if (transcriptRef.current && stickToBottomRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  });

  useEffect(() => {
    onCompactingChange?.(compacting);
    return () => {
      if (compacting) onCompactingChange?.(false);
    };
  }, [compacting, onCompactingChange]);

  // This panel is remounted per agent; a summary still being written for
  // the previous one must not land afterwards.
  useEffect(() => () => compactAbortRef.current?.abort(), []);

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
    return (await compactTranscript(auto ? "auto" : "manual")) !== "stopped";
  }

  /** Summarize older messages of `source` (by default the agent's
   *  transcript) and make the result the agent's transcript. `mode` picks
   *  the notice: "auto" before a send, "overflow" after a request that was
   *  too long, "manual" for /compact. */
  async function compactTranscript(
    mode: "manual" | "auto" | "overflow",
    source?: unknown[],
  ): Promise<RecoveryCompaction> {
    const auto = mode !== "manual";
    const sessionId = useChatSessions.getState().activeSessionId;
    const before = agent.state.messages as unknown[];
    const beforeLength = before.length;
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
        source ?? before,
        agent.state.model.contextWindow,
        controller.signal,
      );
      if (controller.signal.aborted) return "stopped";
      if (!outcome.ok) {
        // An automatic attempt that finds nothing to do stays quiet.
        if (outcome.reason === "failed") {
          setNotice("Couldn't summarize the conversation. Try /compact again.");
        } else if (!auto) {
          setNotice("Nothing to summarize yet: only the latest exchange is in the chat.");
        }
        return "unchanged";
      }
      // The chat may have been switched while the summary was being written;
      // the caller must not go on to prompt this (now detached) agent.
      if (sessionId === null || useChatSessions.getState().activeSessionId !== sessionId) return "stopped";
      // Something else wrote to the transcript meanwhile (e.g. a quick
      // action); the summary no longer covers it, so drop the summary.
      if (agent.state.messages !== before || before.length !== beforeLength) return "unchanged";
      (agent.state as { messages: unknown[] }).messages = withSystemOf(before, outcome.messages);
      await useChatSessions.getState().applyCompaction(sessionId, outcome.messages, outcome.carried);
      setNotice(
        mode === "overflow"
          ? "The request was too long for the model's context, so earlier messages were summarized and it was sent again."
          : auto
            ? "The chat was close to the model's context limit, so earlier messages were summarized."
            : null,
      );
      return "compacted";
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
    runningRef.current = true;
    setError(null);
    setNotice(null);
    abortedRef.current = false;
    try {
      // A provider error ends the run with an error reply (shown in the
      // transcript); one that says the request was too long is retried once
      // after compacting.
      const end = await runWithOverflowRecovery(() => agent.prompt(buildUserMessage(text, images)), {
        messages: () => agent.state.messages,
        compact: (transcript) => compactTranscript("overflow", transcript),
        continueRun: () => agent.continue(),
        hasQueuedMessages: () => agent.hasQueuedMessages(),
        stopped: () => abortedRef.current,
      });
      // Queued messages would hit the same wall; give them back.
      if (end.kind === "error" && end.overflow) returnQueuedToComposer();
    } catch (e) {
      // A user-initiated Stop rejects too; that isn't an error worth showing.
      if (!abortedRef.current) {
        setError(e instanceof Error ? e.message : String(e));
        returnQueuedToComposer();
      }
    } finally {
      runningRef.current = false;
      setRunning(false);
      setStatus(null);
      setStartedAt(null);
    }
  }

  function stop() {
    if (compactAbortRef.current) {
      compactAbortRef.current.abort();
      // A compaction on its own (/compact, or before a send) just ends; one
      // that recovers a run ends the run too.
      if (!runningRef.current) return;
    }
    abortedRef.current = true;
    returnQueuedToComposer();
    onStop();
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

  // The chat shows the conversation; the agent's system message isn't part of it.
  const messages = conversationOf(agent.state.messages ?? []);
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
  // Results whose call is in the transcript render inside that call's card.
  const toolResults: ToolResults = new Map();
  {
    const callIds = new Set<string>();
    for (const m of [...messages, streamingMessage] as any[]) {
      if (m?.role === "assistant")
        for (const c of m.content ?? []) if (c?.type === "toolCall" && c.id) callIds.add(c.id);
    }
    for (const m of messages as any[]) {
      if (m?.role === "toolResult" && m.toolCallId && callIds.has(m.toolCallId))
        toolResults.set(m.toolCallId, m);
    }
  }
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
      <div ref={transcriptRef} className="transcript" onScroll={onTranscriptScroll}>
        {messages.length === 0 && !streamingMessage && (
          <div className="chat-empty">
            <div className="chat-empty-mark" aria-hidden="true"><IconSparkle size={18} /></div>
            <h3>Ask about your network</h3>
            <p>
              The agent can inspect devices, run show commands and edit the diagram.
              Config changes always wait for your approval.
            </p>
            <div className="chat-suggestions">
              {SUGGESTIONS.map((q) => (
                <button
                  key={q}
                  className="chat-suggestion"
                  onClick={() => {
                    onInputChange(q);
                    textareaRef.current?.focus();
                  }}
                >
                  {q}
                </button>
              ))}
            </div>
            <div className="chat-empty-foot">
              Type <span className="kbd">/</span> for commands like <code>/model</code> and{" "}
              <code>/reasoning</code>
            </div>
          </div>
        )}
        {messages.flatMap((m: any, i: number) =>
          // A finished assistant message replaces its streamed partial, which
          // already animated in — don't play it twice.
          renderMessage(m, i, setLightbox, i >= liveIndex && !streamed.has(i), toolResults, renderToolBody),
        )}
        {/* Partial assistant message for the in-flight turn. The agent clears
            streamingMessage and pushes the final message in the same step, so
            this never double-renders the completed message. */}
        {streamingMessage && renderMessage(streamingMessage, -1, setLightbox, true, toolResults, renderToolBody)}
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
          <div className="msg error enter" role="alert">
            <strong>Something went wrong.</strong> {error}
          </div>
        )}
        {notice && <div className="msg notice enter">{notice}</div>}
      </div>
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
        <div className={`composer-box${compacting ? " disabled" : ""}`}>
        <textarea
          ref={textareaRef}
          value={input}
          rows={1}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={
            running ? "Add to the conversation — sent after the current step" : "Ask the agent…"
          }
          disabled={compacting}
        />
      <div className="composer-bar" ref={barRef}>
        <button
          className={`composer-chip${picker === "model" ? " open" : ""}`}
          onClick={() => setPicker((p) => (p === "model" ? null : "model"))}
          title={`${activeModel.name} — change model (/model)`}
        >
          <span className="composer-chip-label">{shortModelName(activeModel.name)}</span>
          <IconChevronDown size={11} />
        </button>
        {activeModel.reasoning && (
          <button
            className={`composer-chip${picker === "reasoning" ? " open" : ""}`}
            onClick={() => setPicker((p) => (p === "reasoning" ? null : "reasoning"))}
            title={`Reasoning effort: ${LEVEL_LABEL[activeModel.level]} (/reasoning)`}
          >
            <IconBrain size={12} />
            <span className="composer-chip-label">{LEVEL_LABEL[activeModel.level]}</span>
            <IconChevronDown size={11} />
          </button>
        )}
        <button
          className="composer-chip icon attach"
          onClick={() => {
            setPicker(null);
            fileInputRef.current?.click();
          }}
          disabled={!activeModel.vision || compacting}
          aria-label="Attach images"
          title={
            activeModel.vision
              ? "Attach images (you can also paste or drop them)"
              : `${activeModel.name} can't read images`
          }
        >
          <IconPaperclip size={14} />
        </button>
        {running && (input.trim() || attachments.length > 0) && (
          <button className="composer-queue-btn" onClick={send} disabled={!canSend} title="Sent to the agent after its current step">
            Queue
          </button>
        )}
        {running || compacting ? (
          <button
            className="send-btn stop"
            onClick={stop}
            title={compacting ? "Stop summarizing" : "Stop the current turn"}
            aria-label="Stop"
          >
            <IconStop size={14} />
          </button>
        ) : (
          <button className="send-btn" onClick={send} disabled={!canSend} title="Send (Enter)" aria-label="Send">
            <IconArrowUp size={15} />
          </button>
        )}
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
      </div>
      {lightbox && (
        <div className="modal-overlay image-lightbox" onMouseDown={() => setLightbox(null)}>
          <img src={imageSrc(lightbox)} alt="Attached image, full size" />
        </div>
      )}
    </div>
  );
}

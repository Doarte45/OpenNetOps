import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SidecarClient } from "./lib/sidecar";
import type { ChatAgent } from "./agent/agent";
import { useAgentModelSync } from "./agent/useAgentModelSync";
import { harnessOf, useChatSessions, type ChatSession } from "./agent/chatSessionStore";
import { ThreadInbox } from "./agent/ThreadInbox";
import { threadDevices, useThreadActivity } from "./agent/threads";
import { useCatalogInfo, useModels } from "./agent/modelStore";
import { effectiveThinkingLevel, reasoningSupport } from "./agent/models";
import type { ApprovalDecision, ApprovalRequest } from "./agent/tools";
import {
  AppActivityBar, buildTopologyView, ChatPanel, CommandPalette, CredentialManagerModal, getCachedAgentModule,
  Gns3Modal, HelpOverlay, latestUserText, LazyModal, loadAgentModule, ModelManagerModal, OperationHistoryPanel,
  StatePanel, UnlockModal, ValidationPanel,
} from "./appShellHelpers";
import { NodePalette } from "./editor/NodePalette";
import { Canvas } from "./editor/Canvas";
import { CanvasToolbar } from "./editor/CanvasToolbar";
import { gns3PowerCommands, useGns3, useGns3Sync } from "./gns3/gns3Store";
import {
  adoptCanvasAsGns3State,
  closeGns3Project,
  confirmGns3Removal,
  installGns3Sync,
  noteGns3ProjectOpened,
  refreshFromGns3,
} from "./gns3/gns3Sync";
import {
  applyCredentialDefaults,
  loadTemplateDefaults,
  vendorOverrides,
} from "./gns3/templateDefaults";
import type { Gns3Project } from "./types/api";
import { Inspector } from "./editor/Inspector";
import { useBackendWarnings } from "./editor/backendWarnings";
import { PanelHeader, SIDE_VIEW_LABELS, SIDE_VIEWS, type SideView } from "./editor/ActivityBar";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { BrandMark } from "./ui/BrandMark";
import { notify, notifyError } from "./ui/notify";
import { AGENT_BUSY_MESSAGE, confirmCloseTerminals, confirmDiscard, confirmStopRun as askStopRun } from "./appPrompts";
import { AppTerminalDock, toggleTerminal } from "./AppTerminalDock";
import { resetStateCheck, useStateCheck } from "./stateCheck/stateCheckStore";
import { useComposerBridge } from "./agent/composerBridge";
import { recordOperation, useOperationHistory } from "./agent/operationHistoryStore";
import { createOperationRunner } from "./agent/operationRunner";
import type { Command } from "./editor/CommandPalette";
import { MenuButton, type MenuItem } from "./editor/MenuButton";
import { saveSimConfig } from "./editor/simConfig";
import { MOD } from "./editor/shortcuts";
import { fitView, focusNodes } from "./editor/canvasBridge";
import { useTopology } from "./editor/topologyStore";
import { removeSelectionAfter } from "./editor/removeSelection";
import { useCredentialRefs } from "./editor/credentialRefsStore";
import { useRuntimeStatus } from "./agent/runtimeStatusStore";
import { findQuickAction, repairQuickActionCalls, runQuickAction } from "./agent/quickActions";
import { conversationOf, messageText, withSystemOf } from "./agent/transcript";
import { IconDocument, IconPlus, IconSearch } from "./ui/icons";
import { ToolbarActions } from "./ToolbarActions";
import { cycleThemePreference } from "./theme/theme";
import { useStoredState } from "./ui/useStoredState";

interface PendingApproval {
  request: ApprovalRequest;
  resolve(decision: ApprovalDecision): void;
}

interface PendingUnlock {
  /** Why the prompt appeared, shown in the modal. */
  context?: string;
  /** Resolves the awaiting caller(s) and clears the prompt. */
  settle(ok: boolean): void;
}

/** Width of the floating inspector (matches .inspector-float in styles/11-design-details.css). */
const INSPECTOR_WIDTH = 296;

/** Width of the activity bar column (matches .activity-bar in styles/05-overlays-and-sidebar.css). */
const ACTIVITY_BAR_WIDTH = 44;

export function App() {
  const [sidecar, setSidecar] = useState<SidecarClient | null>(null);
  const [sidecarErr, setSidecarErr] = useState<string | null>(null);
  // True while the sidecar has crashed and main is respawning it.
  const [sidecarDown, setSidecarDown] = useState(false);
  const [credsUnlocked, setCredsUnlocked] = useState(false);
  const [credentialRefs, setCredentialRefs] = useState<string[]>([]);
  useEffect(() => {
    useCredentialRefs.setState({ known: credsUnlocked ? credentialRefs : null });
  }, [credsUnlocked, credentialRefs]);
  const [credentialManagerOpen, setCredentialManagerOpen] = useState(false);
  const [gns3ModalOpen, setGns3ModalOpen] = useState(false);
  const [modelManagerOpen, setModelManagerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [vendors, setVendors] = useState<string[]>([]);
  const [agent, setAgent] = useState<ChatAgent | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [pendingUnlock, setPendingUnlock] = useState<PendingUnlock | null>(null);
  // Bumped after each canvas quick action so ChatPanel re-renders against
  // the freshly-mutated agent.state.messages (pi-agent-core's setter does
  // not emit subscriber events on assignment).
  const [transcriptTick, setTranscriptTick] = useState(0);
  const [showInterfaceLabels, setShowInterfaceLabels] = useStoredState("showInterfaceLabels", true);

  // ---- side panel: one view at a time, chosen from the activity bar ----
  const [sideView, setSideView] = useStoredState<SideView>("sideView", "threads", SIDE_VIEWS);
  const [panelOpen, setPanelOpen] = useStoredState("panelOpen", true);
  const [panelWidth, setPanelWidth] = useStoredState("panelWidth", 260);
  // VS Code behaviour: clicking the open view's icon hides the panel; any
  // other icon switches to it (opening the panel if hidden).
  const sideViewRef = useRef(sideView);
  sideViewRef.current = sideView;
  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  const selectSideView = useCallback((view: SideView) => {
    if (panelOpenRef.current && sideViewRef.current === view) {
      setPanelOpen(false);
    } else {
      setSideView(view);
      setPanelOpen(true);
    }
  }, [setPanelOpen, setSideView]);
  const showSideView = useCallback((view: SideView) => {
    setSideView(view);
    setPanelOpen(true);
  }, [setPanelOpen, setSideView]);
  const togglePanel = useCallback(() => setPanelOpen((v) => !v), [setPanelOpen]);
  // The lens dock's timestamp and the agent's check_state card ask for the
  // State panel.
  const loadSeq = useTopology((s) => s.loadSeq);
  useEffect(() => {
    resetStateCheck();
  }, [loadSeq]);
  const statePanelRequest = useStateCheck((s) => s.panelRequest);
  useEffect(() => {
    if (statePanelRequest > 0) showSideView("state");
  }, [statePanelRequest, showSideView]);
  // The right column (inspector + agent chat) can be hidden too, like VS
  // Code's secondary sidebar. It stays mounted while hidden so a running
  // turn, queued messages and the composer draft survive.
  const [agentPanelOpen, setAgentPanelOpen] = useStoredState("agentPanelOpen", true);
  const toggleAgentPanel = useCallback(() => setAgentPanelOpen((v) => !v), [setAgentPanelOpen]);

  const [rightWidth, setRightWidth] = useStoredState("rightWidth", 420);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const layoutColsRef = useRef({ panelOpen, panelWidth, agentPanelOpen, rightWidth });
  layoutColsRef.current = { panelOpen, panelWidth, agentPanelOpen, rightWidth };

  // During column resize, mutate gridTemplateColumns directly inside rAF so
  // dragging never re-renders the React tree or writes localStorage per pixel;
  // commit React state + localStorage once on mouseup.
  const startColResize = useCallback(
    (side: "panel" | "right") => (e: React.MouseEvent) => {
      e.preventDefault();
      const ws = workspaceRef.current;
      const rect = ws?.getBoundingClientRect();
      if (!ws || !rect) return;
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      let latest = side === "panel" ? layoutColsRef.current.panelWidth : layoutColsRef.current.rightWidth;
      let rafId: number | null = null;
      const applyCols = () => {
        rafId = null;
        const c = layoutColsRef.current;
        const pw = side === "panel" ? latest : c.panelWidth;
        const rw = side === "right" ? latest : c.rightWidth;
        ws.style.gridTemplateColumns = `${ACTIVITY_BAR_WIDTH}px ${c.panelOpen ? `${pw}px 1px ` : ""}minmax(0, 1fr)${c.agentPanelOpen ? ` 1px ${rw}px` : ""}`;
      };
      const onMove = (ev: MouseEvent) => {
        latest =
          side === "panel"
            ? Math.max(180, Math.min(480, ev.clientX - rect.left - ACTIVITY_BAR_WIDTH))
            : Math.max(280, Math.min(720, rect.right - ev.clientX));
        if (rafId === null) rafId = requestAnimationFrame(applyCols);
      };
      const onUp = () => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        if (side === "panel") setPanelWidth(latest);
        else setRightWidth(latest);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [setPanelWidth, setRightWidth],
  );

  // ---- topology (from Zustand) ----
  // Subscribe only to low-frequency scalars so 60fps canvas drags never re-render App.
  const structureVersion = useTopology((s) => s.structureVersion);
  const tDirty = useTopology((s) => s.dirty);
  const tFilePath = useTopology((s) => s.filePath);
  const hasSelection = useTopology((s) => s.selection.length > 0);
  const newProject = useTopology((s) => s.newProject);
  const loadFromJSON = useTopology((s) => s.loadFromJSON);
  const toJSON = useTopology((s) => s.toJSON);
  const setFilePath = useTopology((s) => s.setFilePath);
  const markClean = useTopology((s) => s.markClean);
  const setBackendWarnings = useBackendWarnings((s) => s.setWarnings);
  const tGns3Link = useTopology((s) => s.gns3Link);
  useGns3Sync(sidecar, tGns3Link);
  useEffect(() => installGns3Sync(), []);

  /** Vendor ids for the inspector; a failure is retried after a sidecar restart. */
  const loadVendors = (client: SidecarClient) =>
    void client
      .vendors()
      .then(({ vendors }) => setVendors(vendors))
      .catch(() => {});

  // ---- bring up sidecar on mount (prefetch agent/chat chunks in parallel) ----
  useEffect(() => {
    void import("./agent/agent");
    void import("./agent/ChatPanel");
    (async () => {
      try {
        const client = new SidecarClient(await window.api.getSidecar());
        setSidecar(client);
        loadVendors(client);
      } catch (e) {
        setSidecarErr(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  // ---- approval bridge (with flushSync so the bubble renders immediately) ----
  // Requests are serialized so a second one can never replace (and orphan)
  // the bubble on screen, and every request made before the latest
  // cancelApprovals() resolves "reject" without ever being shown.
  const pendingApprovalRef = useRef<PendingApproval | null>(null);
  const approvalQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const approvalEpochRef = useRef(0);
  const requestApproval = useCallback((request: ApprovalRequest): Promise<ApprovalDecision> => {
    const epoch = approvalEpochRef.current;
    const show = () =>
      new Promise<ApprovalDecision>((resolve) => {
        if (approvalEpochRef.current !== epoch) {
          resolve("reject");
          return;
        }
        const entry: PendingApproval = {
          request,
          resolve: (decision) => {
            if (pendingApprovalRef.current !== entry) return; // already settled
            pendingApprovalRef.current = null;
            setPendingApproval(null);
            resolve(decision);
          },
        };
        pendingApprovalRef.current = entry;
        flushSync(() => setPendingApproval(entry));
      });
    const result = approvalQueueRef.current.then(show, show);
    approvalQueueRef.current = result.catch(() => {});
    return result;
  }, []);
  /** Reject the approval on screen and every one still queued behind it. */
  const cancelApprovals = useCallback(() => {
    approvalEpochRef.current++;
    pendingApprovalRef.current?.resolve("reject");
  }, []);

  // ---- on-demand unlock bridge ----
  // The unlock modal only appears when something actually needs credentials
  // (real-device commands, the credential manager, quick actions). Concurrent
  // triggers share one modal via the in-flight promise; resolves true once
  // unlocked, false on cancel.
  const credsUnlockedRef = useRef(credsUnlocked);
  credsUnlockedRef.current = credsUnlocked;
  const pendingUnlockRef = useRef<PendingUnlock | null>(null);
  const unlockPromiseRef = useRef<Promise<boolean> | null>(null);
  const requestUnlock = useCallback((context?: string): Promise<boolean> => {
    if (credsUnlockedRef.current) return Promise.resolve(true);
    if (unlockPromiseRef.current) return unlockPromiseRef.current;
    const promise = new Promise<boolean>((resolve) => {
      const entry: PendingUnlock = {
        context,
        settle: (ok) => {
          setPendingUnlock(null);
          pendingUnlockRef.current = null;
          unlockPromiseRef.current = null;
          resolve(ok);
        },
      };
      pendingUnlockRef.current = entry;
      flushSync(() => setPendingUnlock(entry));
    });
    unlockPromiseRef.current = promise;
    return promise;
  }, []);

  // ---- the Operation runner: every command Batch, whatever its Source, runs
  // through it (Vault unlock, Approval, device status, audit record) ----
  const runner = useMemo(
    () =>
      sidecar
        ? createOperationRunner({
            sidecar,
            requestApproval,
            requestUnlock,
            isVaultUnlocked: () => credsUnlockedRef.current,
            getDevices: () => buildTopologyView().devices,
            getDocument: () => {
              const { filePath, loadSeq } = useTopology.getState();
              return { filePath, loadSeq };
            },
            setRuntimeStatus: (device, status) => useRuntimeStatus.getState().setStatus(device, status),
            recordOperation,
            saveSimConfig,
          })
        : null,
    [sidecar, requestApproval, requestUnlock],
  );

  // ---- chat sessions: hydrate from disk on mount ----
  const chatHydrated = useChatSessions((s) => s.hydrated);
  const activeSessionId = useChatSessions((s) => s.activeSessionId);
  const activeMessages = useChatSessions(
    (s) => s.sessions.find((c) => c.id === s.activeSessionId)?.messages,
  );
  const hydrateChats = useChatSessions((s) => s.hydrate);
  const newSessionForPath = useChatSessions((s) => s.newSessionForPath);
  const switchTo = useChatSessions((s) => s.switchTo);
  const updateSessionMessages = useChatSessions((s) => s.updateSessionMessages);
  const persistSession = useChatSessions((s) => s.persistSession);
  const rebindEphemeralToPath = useChatSessions((s) => s.rebindEphemeralToPath);
  const markTitleGenerated = useChatSessions((s) => s.markTitleGenerated);

  useEffect(() => {
    void hydrateChats();
  }, [hydrateChats]);

  // ---- operation history: hydrate the durable audit log on mount ----
  const hydrateOperations = useOperationHistory((s) => s.hydrate);
  const rebindOperationsToPath = useOperationHistory((s) => s.rebindEphemeralToPath);
  useEffect(() => {
    void hydrateOperations();
  }, [hydrateOperations]);

  // ---- model selection: hydrate from settings.json on mount ----
  const selectedModel = useModels((s) => s.selectedModel);
  const thinkingLevel = useModels((s) => s.thinkingLevel);
  const hydrateModels = useModels((s) => s.hydrate);
  useEffect(() => {
    void hydrateModels();
  }, [hydrateModels]);

  // The selected model's catalog entry (real limits/pricing), null until the
  // OpenRouter catalog loads. Both are kept in refs so the agent-build effect
  // reads the current model at construction time without listing it as a
  // dependency (which would tear down a running agent on every model switch).
  const selectedInfo = useCatalogInfo(selectedModel.id);
  const selectedModelRef = useRef(selectedModel);
  selectedModelRef.current = selectedModel;
  const selectedInfoRef = useRef(selectedInfo);
  selectedInfoRef.current = selectedInfo;
  // The stored level is a preference; clamp it to what this model accepts
  // (e.g. "off" on a model that always reasons becomes its lightest level).
  const effectiveLevel = useMemo(
    () => effectiveThinkingLevel(thinkingLevel, reasoningSupport(selectedModel, selectedInfo)),
    [thinkingLevel, selectedModel, selectedInfo],
  );
  const thinkingLevelRef = useRef(effectiveLevel);
  thinkingLevelRef.current = effectiveLevel;

  // ---- chat sessions: when this file is opened from main (or anywhere
  // else), start a fresh empty chat for it. Always-new-on-open per design. ----
  useEffect(() => {
    const off = window.api.onTopologyOpened((path) => {
      // Imported (non-.onops) files are unsaved until promoted, so bind the new
      // chat to null rather than the source path.
      newSessionForPath(path.toLowerCase().endsWith(".onops") ? path : null);
    });
    return off;
  }, [newSessionForPath]);

  // ---- chat sessions: ensure there is always an active session once we are
  // hydrated. If a topology is already open with no chats, start one. ----
  useEffect(() => {
    if (!chatHydrated) return;
    // An id with no session behind it counts as none: the panel would show a
    // thread that the list, the harness chip and persistence can't see.
    if (activeSessionId && useChatSessions.getState().sessions.some((s) => s.id === activeSessionId)) return;
    if (tFilePath) {
      // Prefer the most recently used chat for this file; otherwise create one.
      const candidate = useChatSessions
        .getState()
        .sessions.filter((s) => s.topologyPath === tFilePath)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (candidate) switchTo(candidate.id);
      else newSessionForPath(tFilePath);
    } else {
      // No file open yet — create an ephemeral chat so the panel is usable.
      newSessionForPath(null);
    }
  }, [chatHydrated, activeSessionId, tFilePath, switchTo, newSessionForPath]);

  // ---- device run-status dots belong to the conversation that set them ----
  // (Pending approvals are rejected by the agent effect's cleanup below.)
  useEffect(() => {
    useRuntimeStatus.getState().clearAll();
  }, [activeSessionId]);

  // ---- build a fresh Agent for the active session and seed its transcript ----
  // Bumped per agent so ChatPanel remounts with fresh run state for each one.
  const agentKeyRef = useRef(0);
  // Which chat each agent was built for. For one commit after a chat switch,
  // activeSessionId is already the new chat while `agent` is still the old
  // one; anything that writes a transcript must check they belong together.
  const agentSessionRef = useRef(new WeakMap<ChatAgent, string>());
  // The thread's harness picks the agent and its model settings.
  const activeHarness = useChatSessions((s) => harnessOf(s.sessions.find((c) => c.id === s.activeSessionId)));

  useEffect(() => {
    if (!sidecar || !runner || !activeSessionId) {
      setAgent(null);
      return;
    }
    let cancelled = false;
    let built: ChatAgent | null = null;
    let mod: ReturnType<typeof getCachedAgentModule> = null;
    const sessionId = activeSessionId;
    const seed = useChatSessions.getState().sessions.find((s) => s.id === sessionId)?.messages ?? [];
    const install = (m: NonNullable<ReturnType<typeof getCachedAgentModule>>) => {
      if (cancelled) return;
      mod = m;
      const next: ChatAgent = m.createAgent({
        harness: activeHarness,
        sessionId,
        sidecar,
        runner,
        getTopology: buildTopologyView,
        requestApproval,
        getRequestContext: () => latestUserText(next.state.messages as unknown[]),
        model: selectedModelRef.current,
        modelInfo: selectedInfoRef.current,
        thinkingLevel: thinkingLevelRef.current,
      });
      if (Array.isArray(seed) && seed.length > 0) {
        (next.state as { messages: unknown[] }).messages = withSystemOf(
          next.state.messages,
          repairQuickActionCalls(seed),
        );
      }
      built = next;
      agentKeyRef.current++;
      agentSessionRef.current.set(next, sessionId);
      setAgent(next);
    };
    const cached = getCachedAgentModule();
    if (cached) {
      install(cached);
    } else {
      setAgent(null);
      void loadAgentModule().then(install);
    }
    return () => {
      cancelled = true;
      if (built) {
        if (mod?.isCliAgent(built)) built.dispose();
        else built.abort();
      }
      cancelApprovals();
    };
  }, [sidecar, runner, activeSessionId, activeHarness, requestApproval, cancelApprovals]);

  // ---- apply model + reasoning changes to the live agent in place ----
  const chatBaseUrl = sidecar?.chatBaseUrl ?? null;
  useAgentModelSync({ agent, chatBaseUrl, activeHarness, selectedModel, selectedInfo, effectiveLevel });

  // ---- title generation: dedup in-flight requests across renders ----
  const titleInFlightRef = useRef<Set<string>>(new Set());
  const TITLE_TURN_THRESHOLD = 3;
  const TITLE_IDLE_MS = 25_000;

  // ---- mirror agent transcript into the active session (debounced),
  //      and trigger one-shot LLM title generation when ready. ----
  useEffect(() => {
    if (!agent || !activeSessionId || !sidecar) return;
    // Stale pairing (old agent, new chat): its abort events must not be
    // mirrored into the new chat. The old agent's own flush already ran.
    if (agentSessionRef.current.get(agent) !== activeSessionId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const sessionId = activeSessionId;
    const sc = sidecar;


    const runTitleGeneration = async (messagesSnapshot: unknown[]) => {
      if (titleInFlightRef.current.has(sessionId)) return;
      titleInFlightRef.current.add(sessionId);
      try {
        const session = useChatSessions.getState().sessions.find((s) => s.id === sessionId);
        const { generateChatTitle } = await import("./agent/titleGenerator");
        const title = await generateChatTitle(sc, messagesSnapshot, harnessOf(session));
        await markTitleGenerated(sessionId, title ?? undefined);
      } catch (e) {
        console.warn("[title] generation failed:", e);
        // Still mark as attempted so we don't loop.
        await markTitleGenerated(sessionId);
      } finally {
        titleInFlightRef.current.delete(sessionId);
      }
    };

    /** Not titled yet, not being titled, and the agent is idle. */
    const titleDue = () => {
      const current = useChatSessions.getState().sessions.find((s) => s.id === sessionId);
      return !!current && !current.titleGenerated && !titleInFlightRef.current.has(sessionId) && !agent.state.isStreaming;
    };

    const maybeScheduleTitle = (messagesSnapshot: unknown[]) => {
      if (!titleDue()) return;
      const userTurns = messagesSnapshot.filter((m) => messageText(m, "user")).length;
      const completedExchange = userTurns >= 1 && messagesSnapshot.some((m) => messageText(m, "assistant"));

      if (userTurns >= TITLE_TURN_THRESHOLD && completedExchange) {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        void runTitleGeneration(messagesSnapshot);
        return;
      }

      if (completedExchange) {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          idleTimer = null;
          // Re-check: streaming may have started again, or a title landed.
          if (titleDue()) void runTitleGeneration(conversationOf(agent.state.messages ?? []));
        }, TITLE_IDLE_MS);
      }
    };

    let lastFlushedLen = -1;
    let lastFlushedTail: unknown = null;
    const flush = () => {
      timer = null;
      const messages = conversationOf(agent.state.messages ?? []);
      const tail = messages.length > 0 ? messages[messages.length - 1] : null;
      if (messages.length === lastFlushedLen && tail === lastFlushedTail) {
        maybeScheduleTitle(messages);
        return;
      }
      lastFlushedLen = messages.length;
      lastFlushedTail = tail;
      // By id, not "active": this also runs from the cleanup after a chat
      // switch, when the active chat is already the new one.
      const updated = updateSessionMessages(sessionId, messages);
      if (updated && updated.topologyPath !== null) {
        void persistSession(sessionId);
      }
      maybeScheduleTitle(messages);
    };
    const unsubscribe = agent.subscribe((event) => {
      // Streaming text deltas only touch streamingMessage, not agent.state.messages.
      if (event.type === "message_update") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, 500);
    });
    return () => {
      // Flush any pending write so a fast chat switch (or unmount mid-stream)
      // doesn't lose the last few messages.
      if (timer) {
        clearTimeout(timer);
        flush();
      }
      if (idleTimer) clearTimeout(idleTimer);
      unsubscribe();
    };
  }, [agent, activeSessionId, sidecar, updateSessionMessages, persistSession, markTitleGenerated]);

  // ---- thread inbox: publish what the active thread is doing ----
  // Only one agent exists at a time, so only the active thread can be live.
  // Awaiting approval outranks working: it's the state that needs the user.
  const [agentRunning, setAgentRunning] = useState(false);
  const needsApproval = pendingApproval !== null;
  useEffect(() => {
    if (needsApproval) setAgentPanelOpen(true);
  }, [needsApproval, setAgentPanelOpen]);
  useEffect(() => {
    if (!agent) return;
    setAgentRunning(agent.state.isStreaming);
    return agent.subscribe((event) => {
      if (event.type === "agent_start") setAgentRunning(true);
      else if (event.type === "agent_end") setAgentRunning(false);
    });
  }, [agent]);
  useEffect(() => {
    const setLive = useThreadActivity.getState().setLive;
    if (!activeSessionId) setLive(null);
    else if (pendingApproval) setLive({ sessionId: activeSessionId, phase: "approval" });
    else if (agentRunning) setLive({ sessionId: activeSessionId, phase: "working" });
    else setLive(null);
  }, [activeSessionId, pendingApproval, agentRunning]);

  // ---- canvas scope: mark the devices the active thread has touched ----
  useEffect(() => {
    useThreadActivity.getState().setDevices(threadDevices(activeMessages ?? []));
  }, [activeMessages]);

  // ---- leaving the current run (chat switch, open, new) ----
  const [compacting, setCompacting] = useState(false);
  const compactingRef = useRef(false);
  compactingRef.current = compacting;
  const agentBusy = agentRunning || pendingApproval !== null || compacting;
  /** Ask before abandoning a live run; true means go ahead. */
  function confirmStopRun(): Promise<boolean> {
    return askStopRun(agentBusy);
  }
  /** End the live run now (the agent effect's cleanup would also do this on a
   *  chat switch, but some callers change the topology first). */
  function stopRun() {
    agent?.abort();
    cancelApprovals();
  }
  const onChatStop = useCallback(() => {
    cancelApprovals();
    pendingUnlockRef.current?.settle(false);
  }, [cancelApprovals]);

  /** Ask before leaving the open topology: stop a live run, discard edits. */
  async function canLeaveDocument(): Promise<boolean> {
    return (await confirmStopRun()) && (await confirmCloseTerminals()) && (await confirmDiscard(tDirty));
  }

  async function onNewThread() {
    if (!(await confirmStopRun())) return;
    stopRun();
    newSessionForPath(tFilePath);
  }

  // ---- thread inbox: open a thread, switching topology if it needs to ----
  async function onOpenThread(session: ChatSession) {
    if (session.id === activeSessionId) return;
    if (session.topologyPath === tFilePath) {
      if (!(await confirmStopRun())) return;
      stopRun();
      switchTo(session.id);
      return;
    }
    if (session.topologyPath === null) {
      notify("This thread belongs to an unsaved project that is no longer open.");
      return;
    }
    // A running agent reads whatever topology is on the canvas, so it must
    // not outlive a switch to another file.
    if (!(await confirmStopRun())) return;
    if (!(await confirmCloseTerminals()) || !(await confirmDiscard(tDirty, "Discard unsaved changes to this topology?"))) return;
    stopRun();
    try {
      const file = await window.api.openTopologyPath(session.topologyPath);
      loadFromJSON(JSON.parse(file.contents), file.path);
      switchTo(session.id);
    } catch (e) {
      notifyError(`Couldn't open ${session.topologyPath}: ${e}`);
    }
  }

  // ---- push topology to sidecar whenever the document changes ----
  // Debounced so that dragging a node doesn't fire one HTTP request per frame.
  const lastPushedRef = useRef<string>("");
  // Bumped on every push and when the sidecar is replaced; only the latest
  // push's response may update the dedup marker and the warnings.
  const pushSeqRef = useRef(0);
  useEffect(() => {
    if (!sidecar) return;
    const handle = setTimeout(() => {
      const doc = toJSON();
      const pushedNodes = useTopology.getState().nodes;
      const serialized = JSON.stringify(doc);
      if (serialized === lastPushedRef.current) return;
      // Recorded only once the push lands, so a failed push is retried on the
      // next change. A response overtaken by a newer push or a replaced sidecar
      // is ignored. Warnings are kept with the nodes they were computed for.
      const seq = ++pushSeqRef.current;
      sidecar
        .setTopology(doc)
        .then((res) => {
          if (seq !== pushSeqRef.current) return;
          lastPushedRef.current = serialized;
          setBackendWarnings(res.warnings ?? [], pushedNodes);
        })
        .catch((e) => console.warn("setTopology failed:", e));
    }, 300);
    return () => clearTimeout(handle);
  }, [sidecar, structureVersion, toJSON, setBackendWarnings]);

  // ---- sidecar crash recovery: rebind to a respawned sidecar ----
  // A respawned sidecar has a new port/token and empty in-memory state, so we
  // rebuild the client (which also recreates the agent via its effect), clear
  // the push dedup cache so the current topology is re-sent, and mark the
  // credential store as locked again.
  useEffect(() => {
    const offDown = window.api.onSidecarDown(() => setSidecarDown(true));
    const offRestarted = window.api.onSidecarRestarted((info) => {
      const client = new SidecarClient(info);
      setSidecar(client);
      setSidecarErr(null);
      setSidecarDown(false);
      lastPushedRef.current = "";
      pushSeqRef.current += 1; // drop responses from the dead sidecar
      loadVendors(client);
      // The credential store lived in the dead sidecar's memory, so it is
      // locked again. An open unlock modal holds the dead client — cancel it;
      // the awaiting caller gets a graceful "declined" result.
      pendingUnlockRef.current?.settle(false);
      // Likewise an approval bubble: Approve would resume a tool bound to the
      // dead sidecar.
      cancelApprovals();
      setCredsUnlocked(false);
      setCredentialRefs([]);
      setCredentialManagerOpen(false);
    });
    const offFailed = window.api.onSidecarFailed((message) => {
      setSidecarDown(false);
      setSidecarErr(message);
    });
    return () => {
      offDown();
      offRestarted();
      offFailed();
    };
  }, [cancelApprovals]);

  // ---- closing the window asks first when there are unsaved changes ----
  useEffect(() => {
    window.api.setTopologyDirty(tDirty);
  }, [tDirty]);

  // ---- file menu actions ----
  async function onOpen() {
    if (!(await canLeaveDocument())) return;
    const file = await window.api.openTopologyFile();
    if (!file) return;
    stopRun();
    try {
      const doc = JSON.parse(file.contents);
      // Non-.onops files (e.g. an imported .gns3) are import-only: treat them as
      // unsaved so the title reflects that and a Save promotes them to a fresh
      // .onops file (matching main's import-only path handling).
      const isOnops = file.path.toLowerCase().endsWith(".onops");
      loadFromJSON(doc, isOnops ? file.path : null);
      // The onTopologyOpened broadcast from main also fires here; that handler
      // is what spawns the fresh chat for this file.
    } catch (e) {
      notifyError(`Failed to parse topology JSON: ${e}`);
    }
  }
  function onOpenGns3() {
    setGns3ModalOpen(true);
  }
  /** Import a project from the connected GNS3 server onto the canvas. Like
   *  the example topology it starts unsaved; Save writes an .onops that
   *  stays linked to the GNS3 project. */
  async function openGns3Project(project: Gns3Project): Promise<void> {
    if (!sidecar) throw new Error("The sidecar is not running yet.");
    if (!(await canLeaveDocument())) return;
    const defaults = loadTemplateDefaults();
    const doc = await sidecar.gns3Import(project.project_id, vendorOverrides(defaults));
    applyCredentialDefaults(doc, defaults);
    stopRun();
    window.api.resetTopologyPath();
    loadFromJSON(doc, null);
    // Just read from the server, so it's the baseline canvas edits diff from.
    adoptCanvasAsGns3State();
    noteGns3ProjectOpened(project.project_id, project.status);
    newSessionForPath(null);
    setGns3ModalOpen(false);
  }
  async function onOpenExample() {
    if (!(await canLeaveDocument())) return;
    stopRun();
    try {
      const file = await window.api.openExampleTopology();
      // Unsaved, like an import: main cleared its path so Save goes to Save As.
      loadFromJSON(JSON.parse(file.contents), null);
      newSessionForPath(null);
    } catch (e) {
      notifyError(`Failed to open the example topology: ${e}`);
    }
  }
  /** Save (or Save As); false when cancelled or failed. */
  async function save(asNew = false): Promise<boolean> {
    try {
      const write = asNew ? window.api.saveTopologyAs : window.api.saveTopology;
      const saved = await write(toJSON(), `${useTopology.getState().name}.onops`);
      if (!saved) return false; // the user cancelled the dialog
      const wasEphemeral = tFilePath === null;
      setFilePath(saved);
      markClean();
      // An unsaved project just became a file: attach the active (ephemeral)
      // chat and in-memory operation records to it so they survive a restart.
      if (wasEphemeral) {
        await rebindEphemeralToPath(saved);
        await rebindOperationsToPath(saved);
      }
      return true;
    } catch (e) {
      notifyError(`Failed to save: ${e}`);
      return false;
    }
  }
  const onSave = () => save();
  const onSaveAs = () => save(true);
  async function onNew() {
    if (!(await canLeaveDocument())) return;
    stopRun();
    window.api.resetTopologyPath();
    newProject();
    // Start a fresh ephemeral chat for the new project.
    newSessionForPath(null);
  }

  // ---- credential manager: unlock on demand before opening ----
  const openCredentialManager = useCallback(async () => {
    if (!credsUnlockedRef.current) {
      const ok = await requestUnlock(
        "Managing credentials requires the credential store to be unlocked.",
      );
      if (!ok) return;
    }
    setCredentialManagerOpen(true);
  }, [requestUnlock]);

  // The inspector floats over the right of the canvas; if it opens on top of
  // the node just selected, pan just enough to uncover it. Never zooms, and
  // the canvas skips it mid-drag or while a context menu is open.
  const inspectorOpen = hasSelection;
  useEffect(() => {
    if (!inspectorOpen) return;
    const ids = useTopology
      .getState()
      .selection.filter((s) => s.kind === "node")
      .map((s) => s.id);
    const t = setTimeout(() => focusNodes(ids, { panOnly: true }), 30);
    return () => clearTimeout(t);
  }, [inspectorOpen]);

  // ---- status indicator ----
  const status = useMemo(() => {
    if (sidecarErr) return { kind: "err" as const, text: sidecarErr };
    if (sidecarDown) return { kind: "err" as const, text: "backend restarting…" };
    if (!sidecar) return { kind: "" as const, text: "starting sidecar…" };
    const filePart = tFilePath
      ? tFilePath.split(/[\\/]/).pop()!.replace(/\.onops$/i, "")
      : "Untitled";
    return { kind: "ok" as const, text: filePart };
  }, [sidecarErr, sidecarDown, sidecar, tFilePath]);

  // Keyboard shortcuts: Ctrl/Cmd+S Save, Ctrl/Cmd+Shift+S Save As, Ctrl/Cmd+O Open, Ctrl/Cmd+N New.
  const fileActionsRef = useRef({ onSave, onSaveAs, onOpen, onNew, onOpenExample });
  fileActionsRef.current = { onSave, onSaveAs, onOpen, onNew, onOpenExample };
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const inField =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (inField && (key === "n" || key === "o")) return;
      if (key === "s") {
        e.preventDefault();
        if (e.shiftKey) void fileActionsRef.current.onSaveAs();
        else void fileActionsRef.current.onSave();
      } else if (key === "o") {
        e.preventDefault();
        void fileActionsRef.current.onOpen();
      } else if (key === "n") {
        e.preventDefault();
        void fileActionsRef.current.onNew();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleInterfaceLabels = useCallback(
    () => setShowInterfaceLabels((v) => !v),
    [setShowInterfaceLabels],
  );
  const openExampleCb = useCallback(() => void fileActionsRef.current.onOpenExample(), []);
  const openFileCb = useCallback(() => void fileActionsRef.current.onOpen(), []);
  const openModelManager = useCallback(() => setModelManagerOpen(true), []);
  const quickActionCtxRef = useRef({ agent, runner, updateSessionMessages, persistSession });
  quickActionCtxRef.current = { agent, runner, updateSessionMessages, persistSession };
  const handleQuickAction = useCallback((deviceName: string, actionId: string) => {
    const { agent: curAgent, runner: curRunner, updateSessionMessages: updateMsgs, persistSession: persist } =
      quickActionCtxRef.current;
    if (!curAgent || !curRunner) return;
    const node = useTopology.getState().nodes.find((n) => n.name === deviceName);
    const vendor = node?.netops?.vendor;
    if (!vendor) return;
    const action = findQuickAction(vendor, actionId);
    if (!action) return;
    const busy = () => curAgent.state.isStreaming || !!pendingApprovalRef.current || compactingRef.current;
    if (busy()) {
      notify(AGENT_BUSY_MESSAGE);
      return;
    }
    const sessionId = agentSessionRef.current.get(curAgent) ?? null;
    void runQuickAction(curAgent, curRunner, action, deviceName, {
      canStart: () => {
        if (!busy()) return true;
        notify(AGENT_BUSY_MESSAGE);
        return false;
      },
      onStarted: () => setTranscriptTick((t) => t + 1),
    }).then((wrote) => {
      if (!wrote) return;
      setTranscriptTick((t) => t + 1);
      if (!sessionId) return;
      const msgs = conversationOf(curAgent.state.messages ?? []);
      const updated = updateMsgs(sessionId, msgs);
      if (updated && updated.topologyPath !== null) void persist(sessionId);
    });
  }, []);

  // Discoverability shortcuts: Ctrl/Cmd+K command palette, ? / F1 help overlay.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inField =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        if (e.altKey) toggleAgentPanel();
        else togglePanel();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setHelpOpen(false);
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "F1" || (e.key === "?" && !inField)) {
        e.preventDefault();
        setPaletteOpen(false);
        setHelpOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePanel, toggleAgentPanel]);

  // Command palette entries. Store actions are read lazily via getState() so
  // each run uses the live store; file ops close over the handlers above.
  const commands: Command[] = [
    { id: "file.new", group: "File", title: "New topology", shortcut: `${MOD}+N`, run: onNew },
    { id: "file.open", group: "File", title: "Open topology…", shortcut: `${MOD}+O`, run: () => void onOpen() },
    { id: "file.openExample", group: "File", title: "Open example topology", run: () => void onOpenExample() },
    { id: "file.openGns3", group: "File", title: "Open from GNS3 server…", run: onOpenGns3 },
    {
      id: "file.refreshGns3",
      group: "File",
      title: "Refresh from GNS3",
      run: () => void refreshFromGns3().catch((e) => notifyError(e instanceof Error ? e.message : String(e))),
    },
    ...gns3PowerCommands(),
    { id: "file.save", group: "File", title: "Save", shortcut: `${MOD}+S`, disabled: !(tDirty || !tFilePath), run: () => void onSave() },
    { id: "file.saveAs", group: "File", title: "Save As…", shortcut: `${MOD}+Shift+S`, run: () => void onSaveAs() },
    { id: "edit.undo", group: "Edit", title: "Undo", shortcut: `${MOD}+Z`, run: () => useTopology.getState().undo() },
    { id: "edit.redo", group: "Edit", title: "Redo", shortcut: `${MOD}+Shift+Z`, run: () => useTopology.getState().redo() },
    { id: "edit.selectAll", group: "Edit", title: "Select all", shortcut: `${MOD}+A`, run: () => useTopology.getState().selectAll() },
    {
      id: "edit.delete",
      group: "Edit",
      title: "Delete selection",
      shortcut: "Del",
      run: () => void removeSelectionAfter(confirmGns3Removal, () => useTopology.getState().removeSelected()),
    },
    { id: "tool.select", group: "Tools", title: "Select tool", shortcut: "1", run: () => useTopology.getState().setToolMode("select") },
    { id: "tool.pan", group: "Tools", title: "Pan tool", shortcut: "2", run: () => useTopology.getState().setToolMode("pan") },
    { id: "tool.rect", group: "Tools", title: "Rectangle tool", shortcut: "3", run: () => useTopology.getState().setToolMode("rect") },
    { id: "tool.circle", group: "Tools", title: "Ellipse tool", shortcut: "4", run: () => useTopology.getState().setToolMode("circle") },
    { id: "tool.text", group: "Tools", title: "Text tool", shortcut: "5", run: () => useTopology.getState().setToolMode("text") },
    { id: "tool.link", group: "Tools", title: "Link tool", shortcut: "6 / L", run: () => useTopology.getState().setToolMode("link") },
    { id: "view.panel", group: "View", title: "Toggle side panel", shortcut: `${MOD}+B`, run: togglePanel },
    { id: "view.agent", group: "View", title: "Toggle agent panel", shortcut: `${MOD}+Alt+B`, run: toggleAgentPanel },
    { id: "view.terminal", group: "View", title: "Toggle terminal", shortcut: `${MOD}+J`, run: toggleTerminal },
    { id: "view.threads", group: "View", title: "Show threads", run: () => showSideView("threads") },
    { id: "view.devices", group: "View", title: "Show devices", run: () => showSideView("devices") },
    { id: "view.issues", group: "View", title: "Show issues", run: () => showSideView("issues") },
    { id: "view.operations", group: "View", title: "Show operation history", run: () => showSideView("operations") },
    { id: "view.theme", group: "View", title: "Switch theme (system / light / dark)", run: cycleThemePreference },
    { id: "canvas.fit", group: "Canvas", title: "Fit view", run: () => fitView() },
    { id: "canvas.relayout", group: "Canvas", title: "Relayout topology", run: () => useTopology.getState().relayout() },
    { id: "creds.manage", group: "Credentials", title: "Manage credentials…", run: () => void openCredentialManager() },
    { id: "models.manage", group: "Models", title: "Manage models…", run: () => setModelManagerOpen(true) },
    { id: "help.shortcuts", group: "Help", title: "Keyboard shortcuts", shortcut: "?", run: () => setHelpOpen(true) },
    { id: "help.logs", group: "Help", title: "Open logs folder", run: () => void window.api.openLogsFolder() },
  ];

  const menuItems = (groups: string[]): MenuItem[] =>
    commands
      .filter((c) => groups.includes(c.group))
      .map((c, i, arr) => ({
        label: c.title,
        shortcut: c.shortcut,
        disabled: c.disabled,
        separator: i > 0 && arr[i - 1].group !== c.group,
        run: c.run,
      }));

  return (
    <div className="app">
      <div className="toolbar">
        <div className="toolbar-left">
          <div className="brand" title="OpenNetOps">
            <BrandMark />
          </div>
          <MenuButton label="File" items={menuItems(["File", "Credentials"])} />
          <MenuButton label="Edit" items={menuItems(["Edit"])} />
          <MenuButton label="View" items={menuItems(["View", "Canvas"])} />
          <MenuButton
            label="Help"
            items={[
              { label: "Keyboard shortcuts", shortcut: "?", run: () => { setPaletteOpen(false); setHelpOpen(true); } },
              { label: "Command palette", shortcut: `${MOD}+K`, run: () => { setHelpOpen(false); setPaletteOpen(true); } },
              { label: "Open logs folder", separator: true, run: () => void window.api.openLogsFolder() },
            ]}
          />
          <div className="doc-crumb" title={tFilePath ?? "Not saved yet"}>
            <IconDocument size={13} className="doc-crumb-icon" />
            {status.kind === "err" ? (
              <span className="doc-title-err">{status.text}</span>
            ) : (
              <span className="doc-crumb-name">{status.text}</span>
            )}
            {tDirty && <span className="doc-title-dirty" title="Unsaved changes" />}
          </div>
        </div>
        <button
          className="command-search"
          title={`Search commands (${MOD}+K)`}
          onClick={() => { setHelpOpen(false); setPaletteOpen(true); }}
        >
          <IconSearch size={13} />
          <span className="command-search-label">Search commands</span>
          <span className="kbd">{MOD}+K</span>
        </button>
        <ToolbarActions
          vaultUnlocked={credsUnlocked}
          credentialCount={credentialRefs.length}
          onVaultClick={() => void (credsUnlocked ? openCredentialManager() : requestUnlock())}
          panelOpen={panelOpen}
          onTogglePanel={togglePanel}
          agentPanelOpen={agentPanelOpen}
          onToggleAgentPanel={toggleAgentPanel}
          agentRunning={agentRunning}
        />
      </div>

      {paletteOpen && <LazyModal name="Command palette"><CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} /></LazyModal>}
      {helpOpen && <LazyModal name="Help"><HelpOverlay onClose={() => setHelpOpen(false)} /></LazyModal>}
      {gns3ModalOpen && (
        <LazyModal name="GNS3">
          <Gns3Modal
            onOpenProject={(p) => openGns3Project(p)}
            onCloseProject={(p) => closeGns3Project(p.project_id, p.name)}
            currentProjectId={tGns3Link?.project_id ?? null}
            onConnected={(url) => useGns3.getState().setConnected(url)}
            onClose={() => setGns3ModalOpen(false)}
          />
        </LazyModal>
      )}
      {sidecar && credentialManagerOpen && credsUnlocked && (
        <LazyModal name="Credentials">
          <CredentialManagerModal
            sidecar={sidecar}
            initialRefs={credentialRefs}
            onRefsChanged={setCredentialRefs}
            onClose={() => setCredentialManagerOpen(false)}
          />
        </LazyModal>
      )}
      {modelManagerOpen && <LazyModal name="Models"><ModelManagerModal onClose={() => setModelManagerOpen(false)} /></LazyModal>}
      {sidecar && pendingUnlock && (
        <LazyModal name="Vault unlock">
          <UnlockModal
            context={pendingUnlock.context}
            onUnlocked={(_path, refs) => {
              setCredentialRefs(refs);
              setCredsUnlocked(true);
              pendingUnlock.settle(true);
            }}
            onCancel={() => pendingUnlock.settle(false)}
          />
        </LazyModal>
      )}

      <div
        className="workspace"
        ref={workspaceRef}
        style={{
          gridTemplateColumns: `${ACTIVITY_BAR_WIDTH}px ${panelOpen ? `${panelWidth}px 1px ` : ""}minmax(0, 1fr)${agentPanelOpen ? ` 1px ${rightWidth}px` : ""}`,
        }}
      >
        <AppActivityBar
          active={sideView}
          panelOpen={panelOpen}
          needsApproval={needsApproval}
          onSelect={selectSideView}
        />
        {panelOpen && (
          <>
            <ErrorBoundary key={sideView} name={`${SIDE_VIEW_LABELS[sideView]} panel`} fallbackClassName="side-panel">
            {sideView === "threads" && (
              <ThreadInbox
                topologyPath={tFilePath}
                onOpenThread={(s) => void onOpenThread(s)}
                header={
                  <PanelHeader
                    view="threads"
                    onCollapse={togglePanel}
                    actions={
                      <button
                        className="chat-icon-button"
                        onClick={onNewThread}
                        title="New thread"
                        aria-label="New thread"
                      >
                        <IconPlus />
                      </button>
                    }
                  />
                }
              />
            )}
            {sideView === "devices" && (
              <NodePalette header={<PanelHeader view="devices" onCollapse={togglePanel} />} />
            )}
            <Suspense fallback={<div className="side-panel" />}>
            {sideView === "state" && (
              <StatePanel
                header={<PanelHeader view="state" onCollapse={togglePanel} />}
                sidecar={sidecar}
                runner={runner}
                onAskAgent={() => {
                  useComposerBridge
                    .getState()
                    .prefill(
                      "Look at the latest state check. Explain what's wrong, how the problems relate, and what you'd change to fix them.",
                    );
                  setAgentPanelOpen(true);
                }}
              />
            )}
            {sideView === "issues" && (
              <ValidationPanel header={<PanelHeader view="issues" onCollapse={togglePanel} />} />
            )}
            {sideView === "operations" && (
              <OperationHistoryPanel
                header={<PanelHeader view="operations" onCollapse={togglePanel} />}
              />
            )}
            </Suspense>
            </ErrorBoundary>
            <div className="col-resizer" onMouseDown={startColResize("panel")} />
          </>
        )}
        <div className="canvas-area">
        <div className="canvas-main">
        <ErrorBoundary name="Canvas" fallbackClassName="canvas-host">
        <CanvasToolbar />
        <Canvas
          onToggleInterfaceLabels={toggleInterfaceLabels}
          rightInset={hasSelection ? INSPECTOR_WIDTH + 24 : 0}
          onOpenExample={openExampleCb}
          onOpen={openFileCb}
          onOpenGns3={onOpenGns3}
          showInterfaceLabels={showInterfaceLabels}
          onQuickAction={handleQuickAction}
        />
        </ErrorBoundary>
        {hasSelection && (
          <aside className="inspector-float" aria-label="Inspector">
            <ErrorBoundary name="Inspector">
              <Inspector vendors={vendors} credentialRefs={credentialRefs} />
            </ErrorBoundary>
          </aside>
        )}
        </div>
        <AppTerminalDock sidecar={sidecar} requestUnlock={requestUnlock} onCredentialsChanged={setCredentialRefs} />
        </div>
        {agentPanelOpen && (
          <div className="col-resizer" onMouseDown={startColResize("right")} />
        )}
        <div
          className="right-col"
          style={{ display: agentPanelOpen ? undefined : "none" }}
        >
          <ErrorBoundary name="Chat panel">
          {agent && sidecar ? (
            <Suspense fallback={<div className="chat-placeholder">Initializing agent…</div>}>
              <ChatPanel
                key={agentKeyRef.current}
                agent={agent}
                sidecar={sidecar}
                pendingApproval={pendingApproval}
                topologyPath={tFilePath}
                transcriptTick={transcriptTick}
                onManageModels={openModelManager}
                onStop={onChatStop}
                onCompactingChange={setCompacting}
              />
            </Suspense>
          ) : (
            <div className="chat-placeholder">
              {sidecarErr ? (
                <span>
                  Startup error: {sidecarErr}.{" "}
                  <a href="#" onClick={(e) => { e.preventDefault(); void window.api.openLogsFolder(); }}>
                    Open logs folder
                  </a>
                </span>
              ) : (
                "Initializing agent…"
              )}
            </div>
          )}
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}

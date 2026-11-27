import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { SidecarClient } from "./lib/sidecar";
import { ChatPanel } from "./agent/ChatPanel";
import { UnlockModal } from "./credentials/UnlockModal";
import { CredentialManagerModal } from "./credentials/CredentialManagerModal";
import { createAgent, harnessOfAgent, isCliAgent, type ChatAgent } from "./agent/agent";
import { harnessOf, useChatSessions, type ChatSession } from "./agent/chatSessionStore";
import { ThreadInbox } from "./agent/ThreadInbox";
import { threadDevices, useThreadActivity } from "./agent/threads";
import { useCatalogInfo, useModels } from "./agent/modelStore";
import { ModelManagerModal } from "./agent/ModelManagerModal";
import { buildModel, effectiveThinkingLevel, reasoningSupport } from "./agent/models";
import { generateChatTitle } from "./agent/titleGenerator";
import type { ApprovalDecision, ApprovalRequest, TopologyView } from "./agent/tools";
import { NodePalette } from "./editor/NodePalette";
import { Canvas } from "./editor/Canvas";
import { CanvasToolbar } from "./editor/CanvasToolbar";
import { FileMenu } from "./editor/FileMenu";
import { Gns3Modal } from "./gns3/Gns3Modal";
import { useGns3, useGns3Sync } from "./gns3/gns3Store";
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
import { useIssueCount, ValidationPanel } from "./editor/ValidationPanel";
import { ActivityBar, PanelHeader, SIDE_VIEWS, type SideView } from "./editor/ActivityBar";
import { OperationHistoryPanel } from "./editor/OperationHistoryPanel";
import { StatePanel } from "./stateCheck/StatePanel";
import { resetStateCheck, useStateCheck } from "./stateCheck/stateCheckStore";
import { useComposerBridge } from "./agent/composerBridge";
import { recordOperation, useOperationHistory } from "./agent/operationHistoryStore";
import { createOperationRunner } from "./agent/operationRunner";
import { CommandPalette, type Command } from "./editor/CommandPalette";
import { MenuButton, type MenuItem } from "./editor/MenuButton";
import { HelpOverlay } from "./editor/HelpOverlay";
import { MOD } from "./editor/shortcuts";
import { fitView, focusNodes } from "./editor/canvasBridge";
import { useTopology } from "./editor/topologyStore";
import { useCredentialRefs } from "./editor/credentialRefsStore";
import { useRuntimeStatus } from "./agent/runtimeStatusStore";
import { findQuickAction, repairQuickActionCalls, runQuickAction } from "./agent/quickActions";
import { IconDocument, IconLock, IconPanelLeft, IconPanelRight, IconPlus, IconSearch, IconUnlock } from "./ui/icons";

/** The app mark: a hub with four spokes, same as build/icon.svg. */
function BrandMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 64 64" aria-hidden="true">
      <g stroke="var(--accent)" strokeWidth="5" strokeLinecap="round">
        <line x1="32" y1="32" x2="12" y2="12" />
        <line x1="32" y1="32" x2="52" y2="12" />
        <line x1="32" y1="32" x2="12" y2="52" />
        <line x1="32" y1="32" x2="52" y2="52" />
      </g>
      <circle cx="12" cy="12" r="7" fill="var(--accent)" />
      <circle cx="52" cy="12" r="7" fill="var(--accent)" />
      <circle cx="12" cy="52" r="7" fill="var(--accent)" />
      <circle cx="52" cy="52" r="7" fill="var(--accent)" />
      <circle cx="32" cy="32" r="10" fill="var(--warn)" />
    </svg>
  );
}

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

/** Most recent user-authored text message in an agent transcript, used to
 *  label operation-history records. Returns a generic fallback if none. */
function latestUserText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || typeof m !== "object") continue;
    const msg = m as { role?: unknown; content?: unknown };
    if (msg.role !== "user" || !Array.isArray(msg.content)) continue;
    const text = msg.content
      .filter(
        (c): c is { type: string; text?: string } =>
          !!c && typeof c === "object" && (c as { type?: unknown }).type === "text",
      )
      .map((c) => c.text ?? "")
      .join("")
      .trim();
    if (text) return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  }
  return "Agent run_commands";
}

/** Width of the floating inspector (matches .inspector-float in app.css). */
const INSPECTOR_WIDTH = 296;

/** Width of the activity bar column (matches .activity-bar in app.css). */
const ACTIVITY_BAR_WIDTH = 44;

export function App() {
  const [sidecar, setSidecar] = useState<SidecarClient | null>(null);
  const [sidecarErr, setSidecarErr] = useState<string | null>(null);
  // True while the sidecar has crashed and main is respawning it.
  const [sidecarDown, setSidecarDown] = useState(false);
  const [credsUnlocked, setCredsUnlocked] = useState(false);
  const [, setCredPath] = useState<string | null>(null);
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
  const [showInterfaceLabels, setShowInterfaceLabels] = useState<boolean>(() => {
    const stored = localStorage.getItem("opennetops.showInterfaceLabels");
    return stored === null ? true : stored === "true";
  });

  // ---- side panel: one view at a time, chosen from the activity bar ----
  const [sideView, setSideView] = useState<SideView>(() => {
    const v = localStorage.getItem("opennetops.sideView");
    return SIDE_VIEWS.includes(v as SideView) ? (v as SideView) : "threads";
  });
  const [panelOpen, setPanelOpen] = useState<boolean>(
    () => localStorage.getItem("opennetops.panelOpen") !== "false",
  );
  const [panelWidth, setPanelWidth] = useState<number>(() => {
    const v = Number(localStorage.getItem("opennetops.panelWidth"));
    return Number.isFinite(v) && v > 0 ? v : 260;
  });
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
  }, []);
  const showSideView = useCallback((view: SideView) => {
    setSideView(view);
    setPanelOpen(true);
  }, []);
  const togglePanel = useCallback(() => setPanelOpen((v) => !v), []);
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
  const stateFindings = useStateCheck((s) => s.snapshot?.findings);
  const stateBadge = useMemo(() => {
    const serious = (stateFindings ?? []).filter((f) => f.severity !== "info");
    return { count: serious.length, tone: serious.some((f) => f.severity === "err") ? "err" : "warn" } as const;
  }, [stateFindings]);
  // The right column (inspector + agent chat) can be hidden too, like VS
  // Code's secondary sidebar. It stays mounted while hidden so a running
  // turn, queued messages and the composer draft survive.
  const [agentPanelOpen, setAgentPanelOpen] = useState<boolean>(
    () => localStorage.getItem("opennetops.agentPanelOpen") !== "false",
  );
  const toggleAgentPanel = useCallback(() => setAgentPanelOpen((v) => !v), []);

  const [rightWidth, setRightWidth] = useState<number>(() => {
    const v = Number(localStorage.getItem("opennetops.rightWidth"));
    return Number.isFinite(v) && v > 0 ? v : 420;
  });
  const workspaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    localStorage.setItem("opennetops.sideView", sideView);
  }, [sideView]);
  useEffect(() => {
    localStorage.setItem("opennetops.panelOpen", String(panelOpen));
  }, [panelOpen]);
  useEffect(() => {
    localStorage.setItem("opennetops.panelWidth", String(panelWidth));
  }, [panelWidth]);
  useEffect(() => {
    localStorage.setItem("opennetops.agentPanelOpen", String(agentPanelOpen));
  }, [agentPanelOpen]);
  useEffect(() => {
    localStorage.setItem("opennetops.rightWidth", String(rightWidth));
  }, [rightWidth]);

  const startColResize = useCallback(
    (side: "panel" | "right") => (e: React.MouseEvent) => {
      e.preventDefault();
      const rect = workspaceRef.current?.getBoundingClientRect();
      if (!rect) return;
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (ev: MouseEvent) => {
        if (side === "panel") {
          const x = ev.clientX - rect.left - ACTIVITY_BAR_WIDTH;
          setPanelWidth(Math.max(180, Math.min(480, x)));
        } else {
          const next = Math.max(280, Math.min(720, rect.right - ev.clientX));
          setRightWidth(next);
        }
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [],
  );

  // ---- topology (from Zustand) ----
  const tNodes = useTopology((s) => s.nodes);
  const tLinks = useTopology((s) => s.links);
  const tName = useTopology((s) => s.name);
  const tDirty = useTopology((s) => s.dirty);
  const tFilePath = useTopology((s) => s.filePath);
  const tSelection = useTopology((s) => s.selection);
  const newProject = useTopology((s) => s.newProject);
  const loadFromJSON = useTopology((s) => s.loadFromJSON);
  const toJSON = useTopology((s) => s.toJSON);
  const setFilePath = useTopology((s) => s.setFilePath);
  const markClean = useTopology((s) => s.markClean);
  const setBackendWarnings = useTopology((s) => s.setBackendWarnings);
  const tGns3Link = useTopology((s) => s.gns3Link);
  useGns3Sync(sidecar, tGns3Link);
  useEffect(() => installGns3Sync(), []);

  const gns3Live = useGns3((s) => s.live);
  const gns3StatusMap = useGns3((s) => s.status);
  // Build the TopologyView the agent sees from the same store, derived.
  const topologyView: TopologyView = useMemo(() => {
    const nameById = new Map(tNodes.map((n) => [n.id, n.name]));
    const isDeviceById = new Map(
      tNodes.map((n) => [n.id, !!n.netops?.vendor] as const),
    );
    const selectedDevices = tSelection
      .filter((s) => s.kind === "node" && isDeviceById.get(s.id) === true)
      .map((s) => nameById.get(s.id))
      .filter((n): n is string => typeof n === "string");
    return {
      devices: tNodes
        .filter((n) => !!n.netops?.vendor)
        .map((n) => ({
          name: n.name,
          vendor: n.netops!.vendor,
          mgmt_ip: n.netops!.mgmt_ip,
          tags: n.netops!.tags ?? [],
          transport: n.netops!.transport ?? "ssh",
          gns3_status: n.gns3 && gns3Live ? gns3StatusMap[n.gns3.node_id] ?? null : undefined,
        })),
      links: tLinks
        .map((l) => {
          const src = nameById.get(l.source);
          const tgt = nameById.get(l.target);
          if (!src || !tgt) return null;
          return {
            source: src,
            source_interface: l.source_interface,
            target: tgt,
            target_interface: l.target_interface,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
      selected_devices: selectedDevices,
    };
  }, [tNodes, tLinks, tSelection, gns3Live, gns3StatusMap]);
  const topologyViewRef = useRef<TopologyView>(topologyView);
  topologyViewRef.current = topologyView;

  // ---- bring up sidecar on mount ----
  useEffect(() => {
    (async () => {
      try {
        const info = await window.api.getSidecar();
        const client = new SidecarClient(info);
        setSidecar(client);
        try {
          const { vendors } = await client.vendors();
          setVendors(vendors);
        } catch {
          /* retried after a sidecar restart */
        }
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
            getDevices: () => topologyViewRef.current.devices,
            getDocument: () => {
              const { filePath, loadSeq } = useTopology.getState();
              return { filePath, loadSeq };
            },
            setRuntimeStatus: (device, status) => useRuntimeStatus.getState().setStatus(device, status),
            recordOperation,
          })
        : null,
    [sidecar, requestApproval, requestUnlock],
  );

  // ---- chat sessions: hydrate from disk on mount ----
  const chatHydrated = useChatSessions((s) => s.hydrated);
  const chatSessions = useChatSessions((s) => s.sessions);
  const activeSessionId = useChatSessions((s) => s.activeSessionId);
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
    if (activeSessionId && chatSessions.some((s) => s.id === activeSessionId)) return;
    if (tFilePath) {
      // Prefer the most recently used chat for this file; otherwise create one.
      const candidate = chatSessions
        .filter((s) => s.topologyPath === tFilePath)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (candidate) switchTo(candidate.id);
      else newSessionForPath(tFilePath);
    } else {
      // No file open yet — create an ephemeral chat so the panel is usable.
      newSessionForPath(null);
    }
  }, [chatHydrated, activeSessionId, tFilePath, chatSessions, switchTo, newSessionForPath]);

  // ---- device run-status dots belong to the conversation that set them ----
  // (Pending approvals are rejected by the agent effect's cleanup below.)
  useEffect(() => {
    useRuntimeStatus.getState().clearAll();
  }, [activeSessionId]);

  // ---- build a fresh Agent for the active session and seed its transcript ----
  const activeSession = useMemo(
    () => chatSessions.find((s) => s.id === activeSessionId) ?? null,
    [chatSessions, activeSessionId],
  );
  // We only want to recreate the Agent when the *session id* changes, not on
  // every message edit to that session — otherwise streaming would tear down
  // the running agent. Capture the messages-at-construction-time via a ref.
  const sessionInitialMessagesRef = useRef<unknown[]>([]);
  // Bumped per agent so ChatPanel remounts with fresh run state for each one.
  const agentKeyRef = useRef(0);
  // Which chat each agent was built for. For one commit after a chat switch,
  // activeSessionId is already the new chat while `agent` is still the old
  // one; anything that writes a transcript must check they belong together.
  const agentSessionRef = useRef(new WeakMap<ChatAgent, string>());
  sessionInitialMessagesRef.current = activeSession?.messages ?? [];
  // The thread's harness picks the agent implementation, and the model
  // settings shown (each harness keeps its own).
  const activeHarness = harnessOf(activeSession);
  // The harness whose model settings are loaded (lags during a switch).
  const modelsHarness = useModels((s) => s.settingsFor);
  useEffect(() => {
    void useModels.getState().setHarness(activeHarness);
  }, [activeHarness]);

  useEffect(() => {
    if (!sidecar || !runner || !activeSessionId) {
      setAgent(null);
      return;
    }
    const next = createAgent({
      harness: activeHarness,
      sessionId: activeSessionId,
      sidecar,
      runner,
      getTopology: () => topologyViewRef.current,
      requestApproval,
      getRequestContext: () => latestUserText(next.state.messages as unknown[]),
      model: selectedModelRef.current,
      modelInfo: selectedInfoRef.current,
      thinkingLevel: thinkingLevelRef.current,
    });
    // Seed transcript from persisted session messages. Assignment is supported
    // by pi-agent-core (AgentState.messages has a setter that copies the array).
    const seed = sessionInitialMessagesRef.current;
    if (Array.isArray(seed) && seed.length > 0) {
      // The agent's message format is the same shape we persisted, so we can
      // cast without conversion.
      (next.state as { messages: unknown[] }).messages = repairQuickActionCalls(seed);
    }
    agentKeyRef.current++;
    agentSessionRef.current.set(next, activeSessionId);
    setAgent(next);
    // The agent belongs to one chat on one sidecar. When either changes, its
    // run must end here: otherwise it keeps running unseen, its approvals pop
    // up in the next chat (where Approve would run *its* commands), and Stop
    // no longer reaches it. The Claude Code and Codex harnesses also hold a
    // CLI session per chat: dispose() closes it and settles its run without
    // writing into the chat that's active now (abort() would).
    return () => {
      if (isCliAgent(next)) next.dispose();
      else next.abort();
      cancelApprovals();
    };
  }, [sidecar, runner, activeSessionId, activeHarness, requestApproval, cancelApprovals]);

  // ---- apply model + reasoning changes to the live agent in place ----
  // AgentState.model and .thinkingLevel are mutable and consulted for the next
  // turn, so swapping them mid-conversation just changes what subsequent
  // prompts use — analogous to seeding agent.state.messages by assignment.
  useEffect(() => {
    if (!agent || !sidecar) return;
    // Right after a switch between threads on different harnesses, the
    // store still holds the other harness's model until it re-hydrates.
    if (harnessOfAgent(agent) !== modelsHarness) return;
    if (isCliAgent(agent)) {
      agent.configure(selectedModel, effectiveLevel);
      return;
    }
    (agent.state as { model: unknown }).model = buildModel(
      selectedModel,
      selectedInfo,
      sidecar.chatBaseUrl,
    );
    (agent.state as { thinkingLevel: unknown }).thinkingLevel = effectiveLevel;
  }, [agent, sidecar, modelsHarness, selectedModel, selectedInfo, effectiveLevel]);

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

    const countUserTextMessages = (messages: unknown[]): number => {
      let n = 0;
      for (const m of messages) {
        if (!m || typeof m !== "object") continue;
        const msg = m as { role?: unknown; content?: unknown };
        if (msg.role !== "user" || !Array.isArray(msg.content)) continue;
        const hasText = msg.content.some(
          (c) =>
            !!c &&
            typeof c === "object" &&
            (c as { type?: unknown }).type === "text" &&
            typeof (c as { text?: unknown }).text === "string" &&
            ((c as { text: string }).text.trim().length > 0),
        );
        if (hasText) n++;
      }
      return n;
    };

    const hasAssistantText = (messages: unknown[]): boolean => {
      for (const m of messages) {
        if (!m || typeof m !== "object") continue;
        const msg = m as { role?: unknown; content?: unknown };
        if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
        const hit = msg.content.some(
          (c) =>
            !!c &&
            typeof c === "object" &&
            (c as { type?: unknown }).type === "text" &&
            typeof (c as { text?: unknown }).text === "string" &&
            ((c as { text: string }).text.trim().length > 0),
        );
        if (hit) return true;
      }
      return false;
    };

    const runTitleGeneration = async (messagesSnapshot: unknown[]) => {
      if (titleInFlightRef.current.has(sessionId)) return;
      titleInFlightRef.current.add(sessionId);
      try {
        const harness = harnessOf(
          useChatSessions.getState().sessions.find((s) => s.id === sessionId),
        );
        const title = await generateChatTitle(sc, messagesSnapshot, harness);
        await markTitleGenerated(sessionId, title ?? undefined);
      } catch (e) {
        console.warn("[title] generation failed:", e);
        // Still mark as attempted so we don't loop.
        await markTitleGenerated(sessionId);
      } finally {
        titleInFlightRef.current.delete(sessionId);
      }
    };

    const maybeScheduleTitle = (messagesSnapshot: unknown[]) => {
      const current = useChatSessions
        .getState()
        .sessions.find((s) => s.id === sessionId);
      if (!current || current.titleGenerated === true) return;
      if (titleInFlightRef.current.has(sessionId)) return;
      if (agent.state.isStreaming) return;

      const userTurns = countUserTextMessages(messagesSnapshot);
      const completedExchange = userTurns >= 1 && hasAssistantText(messagesSnapshot);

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
          // Re-check inside the timer — state may have changed (streaming
          // started again, title already generated, etc.).
          const live = useChatSessions
            .getState()
            .sessions.find((s) => s.id === sessionId);
          if (!live || live.titleGenerated === true) return;
          if (agent.state.isStreaming) return;
          if (titleInFlightRef.current.has(sessionId)) return;
          const liveMessages = (agent.state.messages ?? []) as unknown[];
          void runTitleGeneration(liveMessages);
        }, TITLE_IDLE_MS);
      }
    };

    const flush = () => {
      timer = null;
      const messages = (agent.state.messages ?? []) as unknown[];
      // By id, not "active": this also runs from the cleanup after a chat
      // switch, when the active chat is already the new one.
      const updated = updateSessionMessages(sessionId, messages);
      if (updated && updated.topologyPath !== null) {
        void persistSession(sessionId);
      }
      maybeScheduleTitle(messages);
    };
    const unsubscribe = agent.subscribe(() => {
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
  }, [needsApproval]);
  const issues = useIssueCount();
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
  const activeMessages = activeSession?.messages;
  useEffect(() => {
    useThreadActivity.getState().setDevices(threadDevices(activeMessages ?? []));
  }, [activeMessages]);

  // ---- leaving the current run (chat switch, open, new) ----
  const [compacting, setCompacting] = useState(false);
  const compactingRef = useRef(false);
  compactingRef.current = compacting;
  const agentBusy = agentRunning || pendingApproval !== null || compacting;
  /** Ask before abandoning a live run; true means go ahead. */
  function confirmStopRun(): boolean {
    if (!agentBusy) return true;
    return confirm("The agent is still running in this thread. Stop it and continue?");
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

  function onNewThread() {
    if (!confirmStopRun()) return;
    stopRun();
    newSessionForPath(tFilePath);
  }

  // ---- thread inbox: open a thread, switching topology if it needs to ----
  async function onOpenThread(session: ChatSession) {
    if (session.id === activeSessionId) return;
    if (session.topologyPath === tFilePath) {
      if (!confirmStopRun()) return;
      stopRun();
      switchTo(session.id);
      return;
    }
    if (session.topologyPath === null) {
      alert("This thread belongs to an unsaved project that is no longer open.");
      return;
    }
    // A running agent reads whatever topology is on the canvas, so it must
    // not outlive a switch to another file.
    if (!confirmStopRun()) return;
    if (tDirty && !confirm("Discard unsaved changes to this topology?")) return;
    stopRun();
    try {
      const file = await window.api.openTopologyPath(session.topologyPath);
      loadFromJSON(JSON.parse(file.contents), file.path);
      switchTo(session.id);
    } catch (e) {
      alert(`Couldn't open ${session.topologyPath}: ${e}`);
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
      const serialized = JSON.stringify(doc);
      if (serialized === lastPushedRef.current) return;
      // Recorded only once the push lands, so a failed push (sidecar still
      // starting, a transient error) is retried on the next change instead
      // of being deduplicated away. A response that arrives after a newer
      // push started, or from a sidecar that has since been replaced, is
      // ignored (it would mark the new sidecar as up to date, or show stale
      // warnings).
      const seq = ++pushSeqRef.current;
      sidecar
        .setTopology(doc)
        .then((res) => {
          if (seq !== pushSeqRef.current) return;
          lastPushedRef.current = serialized;
          setBackendWarnings(res.warnings ?? []);
        })
        .catch((e) => console.warn("setTopology failed:", e));
    }, 300);
    return () => clearTimeout(handle);
  }, [sidecar, tNodes, tLinks, tName, toJSON, setBackendWarnings]);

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
      client
        .vendors()
        .then(({ vendors }) => setVendors(vendors))
        .catch(() => {});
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
    if (!confirmStopRun()) return;
    if (tDirty && !confirm("Discard unsaved changes?")) return;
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
      alert(`Failed to parse topology JSON: ${e}`);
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
    if (!confirmStopRun()) return;
    if (tDirty && !confirm("Discard unsaved changes?")) return;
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
    if (!confirmStopRun()) return;
    if (tDirty && !confirm("Discard unsaved changes?")) return;
    stopRun();
    try {
      const file = await window.api.openExampleTopology();
      // Unsaved, like an import: main cleared its path so Save goes to Save As.
      loadFromJSON(JSON.parse(file.contents), null);
      newSessionForPath(null);
    } catch (e) {
      alert(`Failed to open the example topology: ${e}`);
    }
  }
  async function onSave(): Promise<boolean> {
    try {
      const saved = await window.api.saveTopology(toJSON(), `${tName}.onops`);
      if (!saved) return false; // user cancelled the first-time dialog
      const wasEphemeral = tFilePath === null;
      setFilePath(saved);
      markClean();
      // If we just promoted an unsaved project to a real file, attach the
      // active (ephemeral) chat and any in-memory operation records to it so
      // they survive a restart.
      if (wasEphemeral) {
        await rebindEphemeralToPath(saved);
        await rebindOperationsToPath(saved);
      }
      return true;
    } catch (e) {
      alert(`Failed to save: ${e}`);
      return false;
    }
  }
  async function onSaveAs() {
    try {
      const saved = await window.api.saveTopologyAs(toJSON(), `${tName}.onops`);
      if (!saved) return;
      const wasEphemeral = tFilePath === null;
      setFilePath(saved);
      markClean();
      if (wasEphemeral) {
        await rebindEphemeralToPath(saved);
        await rebindOperationsToPath(saved);
      }
    } catch (e) {
      alert(`Failed to save: ${e}`);
    }
  }
  function onNew() {
    if (!confirmStopRun()) return;
    if (tDirty && !confirm("Discard unsaved changes?")) return;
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
  const inspectorOpen = tSelection.length > 0;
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
      // New/Open would throw away the project (and the run) from under the
      // user's typing; Save is harmless anywhere.
      if (inField && (key === "n" || key === "o")) return;
      if (key === "s") {
        e.preventDefault();
        if (e.shiftKey) void onSaveAs();
        else void onSave();
      } else if (key === "o") {
        e.preventDefault();
        void onOpen();
      } else if (key === "n") {
        e.preventDefault();
        onNew();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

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
      run: () =>
        void refreshFromGns3().catch((e) => alert(e instanceof Error ? e.message : String(e))),
    },
    { id: "file.save", group: "File", title: "Save", shortcut: `${MOD}+S`, run: () => void onSave() },
    { id: "file.saveAs", group: "File", title: "Save As…", shortcut: `${MOD}+Shift+S`, run: () => void onSaveAs() },
    { id: "edit.undo", group: "Edit", title: "Undo", shortcut: `${MOD}+Z`, run: () => useTopology.getState().undo() },
    { id: "edit.redo", group: "Edit", title: "Redo", shortcut: `${MOD}+Shift+Z`, run: () => useTopology.getState().redo() },
    { id: "edit.selectAll", group: "Edit", title: "Select all", shortcut: `${MOD}+A`, run: () => useTopology.getState().selectAll() },
    {
      id: "edit.delete",
      group: "Edit",
      title: "Delete selection",
      shortcut: "Del",
      run: () => {
        const s = useTopology.getState();
        const ids = s.selection.filter((x) => x.kind === "node").map((x) => x.id);
        if (confirmGns3Removal(ids)) s.removeSelected();
      },
    },
    { id: "tool.select", group: "Tools", title: "Select tool", shortcut: "1", run: () => useTopology.getState().setToolMode("select") },
    { id: "tool.pan", group: "Tools", title: "Pan tool", shortcut: "2", run: () => useTopology.getState().setToolMode("pan") },
    { id: "tool.rect", group: "Tools", title: "Rectangle tool", shortcut: "3", run: () => useTopology.getState().setToolMode("rect") },
    { id: "tool.circle", group: "Tools", title: "Ellipse tool", shortcut: "4", run: () => useTopology.getState().setToolMode("circle") },
    { id: "tool.text", group: "Tools", title: "Text tool", shortcut: "5", run: () => useTopology.getState().setToolMode("text") },
    { id: "tool.link", group: "Tools", title: "Link tool", shortcut: "6 / L", run: () => useTopology.getState().setToolMode("link") },
    { id: "view.panel", group: "View", title: "Toggle side panel", shortcut: `${MOD}+B`, run: togglePanel },
    { id: "view.agent", group: "View", title: "Toggle agent panel", shortcut: `${MOD}+Alt+B`, run: toggleAgentPanel },
    { id: "view.threads", group: "View", title: "Show threads", run: () => showSideView("threads") },
    { id: "view.devices", group: "View", title: "Show devices", run: () => showSideView("devices") },
    { id: "view.issues", group: "View", title: "Show issues", run: () => showSideView("issues") },
    { id: "view.operations", group: "View", title: "Show operation history", run: () => showSideView("operations") },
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
          <FileMenu
            canSave={tDirty || !tFilePath}
            onNew={onNew}
            onOpen={() => void onOpen()}
            onOpenExample={() => void onOpenExample()}
            onOpenGns3={onOpenGns3}
            onSave={() => void onSave()}
            onSaveAs={() => void onSaveAs()}
            onOpenCredentialManager={() => void openCredentialManager()}
          />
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
          onClick={() => {
            setHelpOpen(false);
            setPaletteOpen(true);
          }}
        >
          <IconSearch size={13} />
          <span className="command-search-label">Search commands</span>
          <span className="kbd">{MOD}+K</span>
        </button>
        <div className="toolbar-right">
          <button
            className={`toolbar-btn cred-lock${credsUnlocked ? " unlocked" : " locked"}`}
            title={
              credsUnlocked
                ? `Credential vault unlocked — ${credentialRefs.length} credential${credentialRefs.length === 1 ? "" : "s"} available to the agent`
                : "Credential vault locked — unlock it so the agent can reach real (SSH) devices"
            }
            onClick={() => void (credsUnlocked ? openCredentialManager() : requestUnlock())}
          >
            {credsUnlocked ? <IconUnlock size={14} /> : <IconLock size={14} />}
            <span>{credsUnlocked ? "Credentials unlocked" : "Credentials locked"}</span>
          </button>
          <span className="toolbar-divider" />
          <button
            className={`toolbar-icon-btn${panelOpen ? " active" : ""}`}
            title={`${panelOpen ? "Hide" : "Show"} side panel (${MOD}+B)`}
            aria-label="Toggle side panel"
            aria-pressed={panelOpen}
            onClick={togglePanel}
          >
            <IconPanelLeft filled={panelOpen} />
          </button>
          <button
            className={`toolbar-icon-btn${agentPanelOpen ? " active" : ""}`}
            title={`${agentPanelOpen ? "Hide" : "Show"} agent panel (${MOD}+Alt+B)`}
            aria-label="Toggle agent panel"
            aria-pressed={agentPanelOpen}
            onClick={toggleAgentPanel}
          >
            <IconPanelRight filled={agentPanelOpen} />
            {!agentPanelOpen && agentRunning && <span className="agent-panel-toggle-dot" />}
          </button>
        </div>
      </div>

      {paletteOpen && (
        <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />
      )}
      {helpOpen && <HelpOverlay onClose={() => setHelpOpen(false)} />}

      {gns3ModalOpen && (
        <Gns3Modal
          onOpenProject={(p) => openGns3Project(p)}
          onCloseProject={(p) => closeGns3Project(p.project_id, p.name)}
          currentProjectId={tGns3Link?.project_id ?? null}
          onConnected={(url) => useGns3.getState().setConnected(url)}
          onClose={() => setGns3ModalOpen(false)}
        />
      )}

      {sidecar && credentialManagerOpen && credsUnlocked && (
        <CredentialManagerModal
          sidecar={sidecar}
          initialRefs={credentialRefs}
          onRefsChanged={setCredentialRefs}
          onClose={() => setCredentialManagerOpen(false)}
        />
      )}

      {modelManagerOpen && (
        <ModelManagerModal onClose={() => setModelManagerOpen(false)} />
      )}

      {sidecar && pendingUnlock && (
        <UnlockModal
          sidecar={sidecar}
          context={pendingUnlock.context}
          onUnlocked={(path, refs) => {
            setCredPath(path);
            setCredentialRefs(refs);
            setCredsUnlocked(true);
            pendingUnlock.settle(true);
          }}
          onCancel={() => pendingUnlock.settle(false)}
        />
      )}

      <div
        className="workspace"
        ref={workspaceRef}
        style={{
          gridTemplateColumns: `${ACTIVITY_BAR_WIDTH}px ${panelOpen ? `${panelWidth}px 1px ` : ""}minmax(0, 1fr)${agentPanelOpen ? ` 1px ${rightWidth}px` : ""}`,
        }}
      >
        <ActivityBar
          active={sideView}
          panelOpen={panelOpen}
          badges={{
            threads: { count: needsApproval ? 1 : 0, tone: "warn" },
            issues: { count: issues.count, tone: issues.hasErrors ? "err" : "warn" },
            state: stateBadge,
          }}
          onSelect={selectSideView}
        />
        {panelOpen && (
          <>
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
            <div className="col-resizer" onMouseDown={startColResize("panel")} />
          </>
        )}
        <div className="canvas-area">
        <div className="canvas-main">
        <CanvasToolbar />
        <Canvas
          onToggleInterfaceLabels={() => {
            const next = !showInterfaceLabels;
            setShowInterfaceLabels(next);
            localStorage.setItem("opennetops.showInterfaceLabels", String(next));
          }}
          rightInset={tSelection.length > 0 ? INSPECTOR_WIDTH + 24 : 0}
          onOpenExample={() => void onOpenExample()}
          onOpen={() => void onOpen()}
          onOpenGns3={onOpenGns3}
          showInterfaceLabels={showInterfaceLabels}
          onQuickAction={(deviceName, actionId) => {
            if (!agent || !runner) return;
            const node = useTopology
              .getState()
              .nodes.find((n) => n.name === deviceName);
            const vendor = node?.netops?.vendor;
            if (!vendor) return;
            const action = findQuickAction(vendor, actionId);
            if (!action) return;
            // Quick actions append to the transcript directly; doing that
            // mid-turn would interleave with the streaming assistant message
            // (or be overwritten by a summary being written).
            const busy = () =>
              agent.state.isStreaming || !!pendingApprovalRef.current || compactingRef.current;
            if (busy()) {
              alert("The agent is busy in this thread. Wait for it to finish (or stop it) first.");
              return;
            }
            const sessionId = agentSessionRef.current.get(agent) ?? null;
            void runQuickAction(agent, runner, action, deviceName, {
              // Re-checked here: a Vault unlock prompt may have been open
              // while a run or approval started.
              canStart: () => {
                if (!busy()) return true;
                alert("The agent is busy in this thread. Wait for it to finish (or stop it) first.");
                return false;
              },
              onStarted: () => setTranscriptTick((t) => t + 1),
            }).then((wrote) => {
              if (!wrote) return;
              setTranscriptTick((t) => t + 1);
              // Persist the synthetic transcript entries — the agent's own
              // subscriber doesn't fire for direct state.messages assignment,
              // so the auto-flush in the messages-mirroring effect never
              // sees these. Mirror to the session store + disk explicitly.
              if (!sessionId) return;
              const msgs = (agent.state.messages ?? []) as unknown[];
              const updated = updateSessionMessages(sessionId, msgs);
              if (updated && updated.topologyPath !== null) void persistSession(sessionId);
            });
          }}
        />
        {tSelection.length > 0 && (
          <aside className="inspector-float" aria-label="Inspector">
            <Inspector vendors={vendors} credentialRefs={credentialRefs} />
          </aside>
        )}
        </div>
        </div>
        {agentPanelOpen && (
          <div className="col-resizer" onMouseDown={startColResize("right")} />
        )}
        <div
          className="right-col"
          style={{ display: agentPanelOpen ? undefined : "none" }}
        >
          {agent && sidecar ? (
            <ChatPanel
              key={agentKeyRef.current}
              agent={agent}
              sidecar={sidecar}
              pendingApproval={pendingApproval}
              topologyPath={tFilePath}
              transcriptTick={transcriptTick}
              onManageModels={() => setModelManagerOpen(true)}
              onStop={onChatStop}
              onCompactingChange={setCompacting}
            />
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
        </div>
      </div>
    </div>
  );
}

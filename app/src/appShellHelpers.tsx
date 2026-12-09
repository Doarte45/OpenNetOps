import { lazy, Suspense, useMemo, type ReactNode } from "react";
import type { TopologyView } from "./agent/tools";
import { messageText } from "./agent/transcript";
import { ActivityBar, type SideView } from "./editor/ActivityBar";
import { useTopology } from "./editor/topologyStore";
import { useIssueCount } from "./editor/validationHooks";
import { useGns3 } from "./gns3/gns3Store";
import { effectiveTransport } from "./lib/hosts";
import { useStateCheck } from "./stateCheck/stateCheckStore";
import { ErrorBoundary } from "./ui/ErrorBoundary";

// Code-split heavy/deferred UI (ChatPanel + react-markdown, closed modals, and
// non-default side panels) off the initial paint path.
export const ChatPanel = lazy(() => import("./agent/ChatPanel").then((m) => ({ default: m.ChatPanel })));
export const UnlockModal = lazy(() => import("./credentials/UnlockModal").then((m) => ({ default: m.UnlockModal })));
export const CredentialManagerModal = lazy(() =>
  import("./credentials/CredentialManagerModal").then((m) => ({ default: m.CredentialManagerModal })),
);
export const ModelManagerModal = lazy(() =>
  import("./agent/ModelManagerModal").then((m) => ({ default: m.ModelManagerModal })),
);
export const Gns3Modal = lazy(() => import("./gns3/Gns3Modal").then((m) => ({ default: m.Gns3Modal })));
export const CommandPalette = lazy(() =>
  import("./editor/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
export const HelpOverlay = lazy(() => import("./editor/HelpOverlay").then((m) => ({ default: m.HelpOverlay })));
export const StatePanel = lazy(() => import("./stateCheck/StatePanel").then((m) => ({ default: m.StatePanel })));
export const ValidationPanel = lazy(() =>
  import("./editor/ValidationPanel").then((m) => ({ default: m.ValidationPanel })),
);
export const OperationHistoryPanel = lazy(() =>
  import("./editor/OperationHistoryPanel").then((m) => ({ default: m.OperationHistoryPanel })),
);

type AgentModule = typeof import("./agent/agent");
let cachedAgentModule: AgentModule | null = null;
export function getCachedAgentModule(): AgentModule | null {
  return cachedAgentModule;
}
export function loadAgentModule(): Promise<AgentModule> {
  if (cachedAgentModule) return Promise.resolve(cachedAgentModule);
  return import("./agent/agent").then((m) => (cachedAgentModule = m));
}

/** Most recent user-authored text message in an agent transcript, used to
 *  label operation-history records. Returns a generic fallback if none. */
export function latestUserText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = messageText(messages[i], "user");
    if (text) return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  }
  return "Agent run_commands";
}

/** Independent Suspense + ErrorBoundary per lazy modal so loading one modal
 *  never hides another open modal or crashes the shell on chunk errors. */
export function LazyModal({ name, children }: { name: string; children: ReactNode }) {
  return (
    <ErrorBoundary name={name}>
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/** Build the agent's TopologyView on demand instead of subscribing App to
 *  60fps node drags and GNS3 status polls. */
export function buildTopologyView(): TopologyView {
  const { nodes, links, selection } = useTopology.getState();
  const { live: gns3Live, status: gns3StatusMap } = useGns3.getState();
  const nameById = new Map(nodes.map((n) => [n.id, n.name]));
  const isDeviceById = new Map(nodes.map((n) => [n.id, !!n.netops?.vendor] as const));
  const selectedDevices = selection
    .filter((s) => s.kind === "node" && isDeviceById.get(s.id) === true)
    .map((s) => nameById.get(s.id))
    .filter((n): n is string => typeof n === "string");
  return {
    devices: nodes
      .filter((n) => !!n.netops?.vendor)
      .map((n) => ({
        name: n.name,
        vendor: n.netops!.vendor,
        mgmt_ip: n.netops!.mgmt_ip,
        tags: n.netops!.tags ?? [],
        transport: effectiveTransport(n.netops!),
        ...(n.netops!.simulated ? { simulated: true as const } : {}),
        gns3_status: n.gns3 && gns3Live ? gns3StatusMap[n.gns3.node_id] ?? null : undefined,
      })),
    links: links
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
}

/** Isolated wrapper so warning/state-badge changes don't re-render App. */
export function AppActivityBar({
  active,
  panelOpen,
  needsApproval,
  onSelect,
}: {
  active: SideView;
  panelOpen: boolean;
  needsApproval: boolean;
  onSelect: (view: SideView) => void;
}) {
  const issues = useIssueCount();
  const stateFindings = useStateCheck((s) => s.snapshot?.findings);
  const stateBadge = useMemo(() => {
    const serious = (stateFindings ?? []).filter((f) => f.severity !== "info");
    return { count: serious.length, tone: serious.some((f) => f.severity === "err") ? "err" : "warn" } as const;
  }, [stateFindings]);
  return (
    <ActivityBar
      active={active}
      panelOpen={panelOpen}
      badges={{
        threads: { count: needsApproval ? 1 : 0, tone: "warn" },
        issues: { count: issues.count, tone: issues.hasErrors ? "err" : "warn" },
        state: stateBadge,
      }}
      onSelect={onSelect}
    />
  );
}

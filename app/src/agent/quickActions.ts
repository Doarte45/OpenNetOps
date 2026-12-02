import type { Agent } from "@earendil-works/pi-agent-core";
import type { Batch, Mode } from "../lib/sidecar";
import type { OperationRunner } from "./operationRunner";

export interface QuickAction {
  id: string;
  label: string;
  /** All of today's are `show`. A `config` one would get the Approval bubble
   *  like any other config Batch (the Operation runner owns that gate). */
  mode: Mode;
  commands: string[];
}

const show = (id: string, label: string, command: string): QuickAction => ({ id, label, mode: "show", commands: [command] });

/** IOS-style CLIs (IOS-XE, EOS). */
const IOS_LIKE: QuickAction[] = [
  show("show_version", "Show version", "show version"),
  show("show_interfaces", "Show interfaces", "show ip interface brief"),
  show("show_ip_route", "Show IP route", "show ip route"),
  show("show_running_config", "Show running-config", "show running-config"),
];

// Per-vendor command templates. Vendor strings match
// backend/opennetops_backend/vendors.py VENDOR_TO_DEVICE_TYPE keys.
const TEMPLATES: Record<string, QuickAction[]> = {
  cisco_ios: [...IOS_LIKE, show("show_arp", "Show ARP", "show arp")],
  cisco_xe: IOS_LIKE,
  cisco_xr: [
    show("show_version", "Show version", "show version"),
    show("show_interfaces", "Show interfaces", "show ipv4 interface brief"),
    show("show_route", "Show route", "show route"),
    show("show_running_config", "Show running-config", "show running-config"),
  ],
  cisco_nxos: [
    show("show_version", "Show version", "show version"),
    show("show_interfaces", "Show interfaces", "show interface brief"),
    show("show_ip_route", "Show IP route", "show ip route"),
    show("show_running_config", "Show running-config", "show running-config"),
  ],
  cisco_asa: [
    show("show_version", "Show version", "show version"),
    show("show_interfaces", "Show interfaces", "show interface ip brief"),
    show("show_route", "Show route", "show route"),
    show("show_running_config", "Show running-config", "show running-config"),
  ],
  arista_eos: IOS_LIKE,
  juniper_junos: [
    show("show_version", "Show version", "show version"),
    show("show_interfaces", "Show interfaces", "show interfaces terse"),
    show("show_route", "Show route", "show route"),
    show("show_configuration", "Show configuration", "show configuration"),
  ],
  huawei_vrp: [
    show("display_version", "Display version", "display version"),
    show("display_interfaces", "Display interfaces", "display ip interface brief"),
    show("display_ip_routing", "Display IP routing", "display ip routing-table"),
    show("display_current", "Display current config", "display current-configuration"),
  ],
  mikrotik_routeros: [
    show("system_resource", "System resource print", "/system resource print"),
    show("ip_address", "IP address print", "/ip address print"),
    show("ip_route", "IP route print", "/ip route print"),
    show("export", "Export config", "/export"),
  ],
  vyos: [
    show("show_version", "Show version", "show version"),
    show("show_interfaces", "Show interfaces", "show interfaces"),
    show("show_ip_route", "Show IP route", "show ip route"),
    show("show_configuration", "Show configuration", "show configuration"),
  ],
  linux: [
    show("ip_addr", "ip addr", "ip addr"),
    show("ip_route", "ip route", "ip route"),
    show("uptime", "uptime", "uptime"),
    show("ss_tlnp", "ss -tlnp", "ss -tlnp"),
  ],
  vpcs: [show("show_ip", "Show IP", "show ip"), show("show", "Show", "show")],
};

export function quickActionsFor(vendor: string): QuickAction[] {
  return TEMPLATES[vendor] ?? [];
}

export function findQuickAction(vendor: string, actionId: string): QuickAction | null {
  return quickActionsFor(vendor).find((a) => a.id === actionId) ?? null;
}

/** Sessions saved before the fix above have quick-action calls keyed by
 *  `toolCallId` instead of `id`, which leaves their chat card spinning and
 *  sends the model a call with no id. Rewrite them on load. */
export function repairQuickActionCalls(messages: unknown[]): unknown[] {
  return messages.map((m: any) => {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) return m;
    if (!m.content.some((c: any) => c?.type === "toolCall" && !c.id && c.toolCallId)) return m;
    return {
      ...m,
      content: m.content.map((c: any) => {
        if (c?.type !== "toolCall" || c.id || !c.toolCallId) return c;
        const { toolCallId, ...rest } = c;
        return { ...rest, id: toolCallId };
      }),
    };
  });
}

/** Prefix of quick-action tool call ids; the chat shows their output expanded. */
export const QUICK_ACTION_ID_PREFIX = "quick_";

let syntheticIdCounter = 0;
function syntheticToolCallId(): string {
  syntheticIdCounter += 1;
  return `${QUICK_ACTION_ID_PREFIX}${Date.now().toString(36)}_${syntheticIdCounter}`;
}

export interface QuickActionHooks {
  /** Checked once the Vault (if needed) is unlocked, just before anything is
   *  sent or written to the transcript; false backs out silently. */
  canStart?: () => boolean;
  /** The in-flight entries were just added to the transcript. */
  onStarted?: () => void;
}

/**
 * Run a Quick action without invoking the LLM and append the result to the
 * agent transcript so it (a) shows up in the chat panel and (b) becomes
 * part of the conversation context on the next agent.prompt() call. The
 * execution itself goes through the Operation runner.
 *
 * Mutation strategy: assign a new array to agent.state.messages. Per
 * pi-agent-core, the setter copies the top-level array; it does NOT notify
 * subscribers, so the caller must trigger its own re-render (App.tsx bumps
 * a tick prop passed to ChatPanel).
 *
 * Resolves true if it wrote to the transcript (false: the Vault stayed locked
 * or `canStart` backed out, and nothing ran).
 */
export async function runQuickAction(
  agent: Agent,
  runner: OperationRunner,
  action: QuickAction,
  deviceName: string,
  hooks: QuickActionHooks = {},
): Promise<boolean> {
  const toolCallId = syntheticToolCallId();
  const batch: Batch = {
    device: deviceName,
    mode: action.mode,
    commands: action.commands,
  };
  const args = { batches: [batch] };
  const request = `Quick action: ${action.label} on ${deviceName}`;
  const controller = new AbortController();

  // Push a synthetic user request + assistant tool call so the transcript
  // shows the in-flight operation. The LLM, on a future turn, will see this
  // as a normal exchange it already performed.
  let callWritten = false;
  const writeCall = () => {
    if (callWritten) return;
    callWritten = true;
    const userMessage = {
      role: "user" as const,
      content: [{ type: "text" as const, text: request }],
    };
    const assistantMessage = {
      role: "assistant" as const,
      content: [
        {
          // pi-agent-core keys tool calls by `id`; the result's toolCallId
          // must match it or the chat card never sees its result.
          type: "toolCall" as const,
          id: toolCallId,
          name: "run_commands",
          arguments: args,
        },
      ],
    };
    agent.state.messages = [...agent.state.messages, userMessage as any, assistantMessage as any];
    hooks.onStarted?.();
  };

  const outcome = await runner.run({
    source: "quick_action",
    request,
    batches: [batch],
    signal: controller.signal,
    unlockContext: () => `Quick action "${action.label}" targets real device ${deviceName}.`,
    onStart: () => {
      if (hooks.canStart && !hooks.canStart()) controller.abort();
      else writeCall();
    },
  });
  // The Vault stayed locked, or the caller backed out: nothing was written.
  if (outcome.status === "declined") return false;
  writeCall(); // a rejected run never reached onStart

  const failedToRun = outcome.error !== undefined;
  const toolResult = {
    role: "toolResult" as const,
    toolCallId,
    toolName: "run_commands",
    content: [{ type: "text" as const, text: failedToRun ? `Quick action failed: ${outcome.error}` : outcome.text }],
    details: outcome.status === "rejected" ? { rejected: true } : failedToRun ? null : outcome.batches,
    // The sidecar itself failed: there are no batches to show per-device
    // status, so flag the whole result as failed.
    isError: failedToRun,
  };
  agent.state.messages = [...agent.state.messages, toolResult as any];
  return true;
}

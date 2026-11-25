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

// Per-vendor command templates. Vendor strings match
// backend/opennetops_backend/vendors.py VENDOR_TO_DEVICE_TYPE keys.
const TEMPLATES: Record<string, QuickAction[]> = {
  cisco_ios: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show ip interface brief"] },
    { id: "show_ip_route", label: "Show IP route", mode: "show", commands: ["show ip route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
    { id: "show_arp", label: "Show ARP", mode: "show", commands: ["show arp"] },
  ],
  cisco_xe: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show ip interface brief"] },
    { id: "show_ip_route", label: "Show IP route", mode: "show", commands: ["show ip route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
  ],
  cisco_xr: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show ipv4 interface brief"] },
    { id: "show_route", label: "Show route", mode: "show", commands: ["show route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
  ],
  cisco_nxos: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show interface brief"] },
    { id: "show_ip_route", label: "Show IP route", mode: "show", commands: ["show ip route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
  ],
  cisco_asa: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show interface ip brief"] },
    { id: "show_route", label: "Show route", mode: "show", commands: ["show route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
  ],
  arista_eos: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show ip interface brief"] },
    { id: "show_ip_route", label: "Show IP route", mode: "show", commands: ["show ip route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
  ],
  juniper_junos: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show interfaces terse"] },
    { id: "show_route", label: "Show route", mode: "show", commands: ["show route"] },
    { id: "show_configuration", label: "Show configuration", mode: "show", commands: ["show configuration"] },
  ],
  huawei_vrp: [
    { id: "display_version", label: "Display version", mode: "show", commands: ["display version"] },
    { id: "display_interfaces", label: "Display interfaces", mode: "show", commands: ["display ip interface brief"] },
    { id: "display_ip_routing", label: "Display IP routing", mode: "show", commands: ["display ip routing-table"] },
    { id: "display_current", label: "Display current config", mode: "show", commands: ["display current-configuration"] },
  ],
  mikrotik_routeros: [
    { id: "system_resource", label: "System resource print", mode: "show", commands: ["/system resource print"] },
    { id: "ip_address", label: "IP address print", mode: "show", commands: ["/ip address print"] },
    { id: "ip_route", label: "IP route print", mode: "show", commands: ["/ip route print"] },
    { id: "export", label: "Export config", mode: "show", commands: ["/export"] },
  ],
  vyos: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show interfaces"] },
    { id: "show_ip_route", label: "Show IP route", mode: "show", commands: ["show ip route"] },
    { id: "show_configuration", label: "Show configuration", mode: "show", commands: ["show configuration"] },
  ],
  linux: [
    { id: "ip_addr", label: "ip addr", mode: "show", commands: ["ip addr"] },
    { id: "ip_route", label: "ip route", mode: "show", commands: ["ip route"] },
    { id: "uptime", label: "uptime", mode: "show", commands: ["uptime"] },
    { id: "ss_tlnp", label: "ss -tlnp", mode: "show", commands: ["ss -tlnp"] },
  ],
  fake: [
    { id: "show_version", label: "Show version", mode: "show", commands: ["show version"] },
    { id: "show_interfaces", label: "Show interfaces", mode: "show", commands: ["show ip interface brief"] },
    { id: "show_ip_route", label: "Show IP route", mode: "show", commands: ["show ip route"] },
    { id: "show_running_config", label: "Show running-config", mode: "show", commands: ["show running-config"] },
  ],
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

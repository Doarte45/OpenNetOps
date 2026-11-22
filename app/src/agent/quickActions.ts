import type { Agent } from "@earendil-works/pi-agent-core";
import type { Batch, BatchResult, SidecarClient } from "../lib/sidecar";
import { useRuntimeStatus } from "./runtimeStatusStore";
import { recordOperation } from "./operationHistoryStore";
import { useTopology } from "../editor/topologyStore";

export interface QuickAction {
  id: string;
  label: string;
  /** Show-only by construction: quick actions skip the approval gate and
   *  record approval "not_required", so a config action must never be added
   *  here without routing it through requestApproval first. */
  mode: "show";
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

function formatBatchResults(results: BatchResult[]): string {
  const lines: string[] = [];
  for (const b of results) {
    lines.push(`== ${b.device} [${b.mode}] ${b.ok ? "OK" : "FAIL"} ==`);
    if (b.error) lines.push(`error: ${b.error}`);
    for (const r of b.results) {
      lines.push(`$ ${r.command}    (${r.duration_ms} ms${r.truncated ? ", truncated" : ""})`);
      lines.push(r.output);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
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

/**
 * Run a quick action without invoking the LLM and append the result to the
 * agent transcript so it (a) shows up in the chat panel and (b) becomes
 * part of the conversation context on the next agent.prompt() call.
 *
 * Mutation strategy: assign a new array to agent.state.messages. Per
 * pi-agent-core, the setter copies the top-level array; it does NOT notify
 * subscribers, so the caller must trigger its own re-render (App.tsx bumps
 * a tick prop passed to ChatPanel).
 */
export async function runQuickAction(
  agent: Agent,
  sidecar: SidecarClient,
  action: QuickAction,
  deviceName: string,
): Promise<void> {
  // Runtime backstop for the type above (e.g. an action built from data).
  if (action.mode !== "show") {
    throw new Error(`quick action ${action.id} is not show-mode; config needs approval`);
  }
  const toolCallId = syntheticToolCallId();
  const batch: Batch = {
    device: deviceName,
    mode: action.mode,
    commands: action.commands,
  };
  const args = { batches: [batch] };

  // Push a synthetic user request + assistant tool call up front so the
  // transcript shows the in-flight operation immediately. The LLM, on a
  // future turn, will see this as a normal exchange it already performed.
  const userMessage = {
    role: "user" as const,
    content: [
      { type: "text" as const, text: `Quick action: ${action.label} on ${deviceName}` },
    ],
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
  agent.state.messages = [
    ...agent.state.messages,
    userMessage as any,
    assistantMessage as any,
  ];

  const status = useRuntimeStatus.getState();
  status.setStatus(deviceName, "running");

  const startedAt = Date.now();
  const topologyPath = useTopology.getState().filePath;
  const request = `Quick action: ${action.label} on ${deviceName}`;

  let resultText: string;
  let ok = false;
  let details: BatchResult[] | null = null;
  let execError: string | undefined;
  try {
    const response = await sidecar.execute([batch]);
    details = response.batches;
    ok = response.batches.every((b) => b.ok);
    resultText = formatBatchResults(response.batches);
  } catch (e) {
    execError = e instanceof Error ? e.message : String(e);
    resultText = `Quick action failed: ${execError}`;
  }

  status.setStatus(deviceName, ok ? "success" : "failed");

  recordOperation({
    source: "quick_action",
    request,
    topologyPath,
    startedAt,
    durationMs: Date.now() - startedAt,
    approval: "not_required",
    devices: [deviceName],
    batches: details,
    error: execError,
  });

  const toolResult = {
    role: "toolResult" as const,
    toolCallId,
    toolName: "run_commands",
    content: [{ type: "text" as const, text: resultText }],
    details,
    // execute() itself threw: there are no batches to show per-device status,
    // so flag the whole result as failed.
    isError: execError !== undefined,
  };
  agent.state.messages = [...agent.state.messages, toolResult as any];
}

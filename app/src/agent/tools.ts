import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Static, TSchema } from "typebox";
import { Type } from "typebox";
import type { Batch, BatchResult, SidecarClient } from "../lib/sidecar";

export type ApprovalDecision = "approve" | "reject";

export interface ApprovalRequest {
  batches: Batch[];
}

export type ApprovalHandler = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export interface DeviceSummary {
  name: string;
  vendor: string;
  mgmt_ip: string;
  tags: string[];
}

export interface LinkSummary {
  source: string; // device name
  source_interface?: string;
  target: string;
  target_interface?: string;
}

export interface TopologyView {
  devices: DeviceSummary[];
  links: LinkSummary[];
}

interface BuildToolsOptions {
  sidecar: SidecarClient;
  getTopology: () => TopologyView;
  requestApproval: ApprovalHandler;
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

const runCommandsParams = Type.Object({
  batches: Type.Array(
    Type.Object({
      device: Type.String({ description: "Device name from the topology" }),
      mode: Type.Union([Type.Literal("show"), Type.Literal("config")]),
      commands: Type.Array(Type.String(), { minItems: 1 }),
    }),
    { minItems: 1 },
  ),
});

const listDevicesParams = Type.Object({});

export function buildTools(opts: BuildToolsOptions): AgentTool<TSchema>[] {
  const runCommands: AgentTool<typeof runCommandsParams> = {
    name: "run_commands",
    label: "Run commands on devices",
    description:
      "Run one or more command batches on network devices over SSH. " +
      "Multiple batches run in parallel. " +
      "Use mode='show' for read-only commands and mode='config' for changes " +
      "(config-mode batches will be shown to the user for approval before execution). " +
      "Do NOT write Python scripts — emit command batches with this tool instead.",
    parameters: runCommandsParams,
    execute: async (_toolCallId, params: Static<typeof runCommandsParams>) => {
      const batches = params.batches as Batch[];
      const needsApproval = batches.some((b) => b.mode === "config");
      if (needsApproval) {
        const decision = await opts.requestApproval({ batches });
        if (decision === "reject") {
          // Per Pi's docs: throw on failure rather than encoding errors in content.
          throw new Error("User rejected the config batch. No commands were executed.");
        }
      }
      const response = await opts.sidecar.execute(batches);
      return {
        content: [{ type: "text", text: formatBatchResults(response.batches) }],
        details: response.batches,
      };
    },
  };

  const listDevices: AgentTool<typeof listDevicesParams> = {
    name: "list_devices",
    label: "List devices in the topology",
    description:
      "Returns the configured devices the harness can reach, plus the links " +
      "between them with per-end interface names (so you know what each port " +
      "is called on each OS).",
    parameters: listDevicesParams,
    execute: async () => {
      const topo = opts.getTopology();
      const lines: string[] = [];
      if (topo.devices.length === 0) {
        lines.push("(no topology loaded)");
      } else {
        lines.push("Devices:");
        for (const d of topo.devices) {
          const tag = d.tags.length ? ` [${d.tags.join(", ")}]` : "";
          const ip = d.mgmt_ip ? `, ${d.mgmt_ip}` : "";
          lines.push(`- ${d.name} (${d.vendor}${ip})${tag}`);
        }
      }
      if (topo.links.length > 0) {
        lines.push("");
        lines.push("Links:");
        for (const l of topo.links) {
          const a = l.source_interface ? `${l.source}:${l.source_interface}` : l.source;
          const b = l.target_interface ? `${l.target}:${l.target_interface}` : l.target;
          lines.push(`- ${a} ↔ ${b}`);
        }
      }
      return { content: [{ type: "text", text: lines.join("\n") }], details: topo };
    },
  };

  return [runCommands as AgentTool<TSchema>, listDevices as AgentTool<TSchema>];
}

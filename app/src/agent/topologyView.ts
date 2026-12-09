// The topology as the agent sees it (TopologyView), and its text form: what
// list_devices returns and what the CLI harnesses inject into user messages.

export interface DeviceSummary {
  name: string;
  vendor: string;
  mgmt_ip: string;
  tags: string[];
  /** "console" when reached through a (GNS3) console rather than SSH. */
  transport?: "ssh" | "console";
  /** Live GNS3 run state ("started", "stopped", …) when known. */
  gns3_status?: string | null;
  /** A Simulated device: the Simulator answers its commands. */
  simulated?: true;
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
  /** Device names the user currently has selected on the canvas. The agent
   *  should treat this as a default scope for ambiguous requests. */
  selected_devices: string[];
}

/** The topology as the agent reads it: devices, links with per-end interface
 *  names, and the canvas selection. list_devices returns this, and the Claude
 *  harness injects it into user messages (claudeAgent.ts). `extra` lines
 *  (e.g. GNS3 project details) go in their own paragraph before the canvas
 *  selection. */
export function formatTopology(topo: TopologyView, extra: string[] = []): string {
  const lines: string[] = [];
  if (topo.devices.length === 0) {
    lines.push("(no topology loaded)");
  } else {
    lines.push("Devices:");
    for (const d of topo.devices) {
      const tag = d.tags.length ? ` [${d.tags.join(", ")}]` : "";
      const via =
        d.transport === "console" ? ", via console" : d.mgmt_ip ? `, ${d.mgmt_ip}` : "";
      const run = d.gns3_status ? `, GNS3 node ${d.gns3_status.replace("_", " ")}` : "";
      const how = d.simulated ? ", simulated" : via;
      lines.push(`- ${d.name} (${d.vendor}${how}${run})${tag}`);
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
  if (extra.length > 0) {
    lines.push("");
    lines.push(...extra);
  }
  if (topo.selected_devices.length > 0) {
    lines.push("");
    lines.push(`Selected on canvas: ${topo.selected_devices.join(", ")}`);
  }
  return lines.join("\n");
}

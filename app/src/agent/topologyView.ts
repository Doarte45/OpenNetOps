/** What the agent sees of the open Topology. */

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

// Which Devices a Terminal session can be opened on, and how it would reach
// each one.
import { DESKTOP_ONLY, has } from "./features";
import { effectiveTransport, isAutomatable } from "./hosts";
import type { NetopsConfig } from "../types/netops";

export type TerminalTransport = "simulated" | "ssh" | "console";

export interface TerminalDevice {
  name: string;
  vendor: string;
  transport: TerminalTransport;
  /** Why a session can't be opened on it, or undefined when it can. */
  unavailable?: string;
  /** A stopped GNS3 node: its node_id, so the picker can offer Start. */
  startable?: string;
  /** Its GNS3 node is starting. */
  starting?: boolean;
}

/** What the dock knows about the open GNS3 project, if any. */
export interface Gns3View {
  /** Connected to the project's server, so statuses are current. */
  live: boolean;
  status: Record<string, string | null>;
  busy: Record<string, boolean>;
}

export const TRANSPORT_LABEL: Record<TerminalTransport, string> = {
  simulated: "Simulated",
  ssh: "SSH",
  console: "Console",
};

/** Every Device on the Topology, in canvas order; Nodes that aren't Devices
 *  (unmanaged switches, shapes) are left out. */
export function terminalDevices(
  nodes: { name: string; netops?: NetopsConfig; gns3?: { node_id: string } }[],
  gns3?: Gns3View,
): TerminalDevice[] {
  const out: TerminalDevice[] = [];
  for (const n of nodes) {
    const netops = n.netops;
    if (!netops?.vendor || !n.name.trim()) continue;
    const transport: TerminalTransport = netops.simulated ? "simulated" : effectiveTransport(netops);
    const device: TerminalDevice = { name: n.name, vendor: netops.vendor, transport, unavailable: unavailable(netops, transport) };
    const id = n.gns3?.node_id;
    const status = id && gns3?.live ? gns3.status[id] : undefined;
    if (!device.unavailable && id && (status === "stopped" || status === "suspended")) {
      device.unavailable = `The GNS3 node is ${status}`;
      device.startable = id;
      device.starting = !!gns3?.busy[id];
    }
    out.push(device);
  }
  return out;
}

function unavailable(netops: NetopsConfig, transport: TerminalTransport): string | undefined {
  if (!has("terminal")) return DESKTOP_ONLY;
  if (!isAutomatable(netops.vendor)) return "Diagram-only OS: nothing can connect to it";
  if (transport === "ssh" && !netops.mgmt_ip?.trim()) return "No management IP";
  if (transport === "console" && !netops.console_port) return "No console port";
  return undefined;
}

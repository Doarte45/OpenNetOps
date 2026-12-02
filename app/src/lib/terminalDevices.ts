// Which Devices a Terminal session can be opened on, and how it would reach
// each one.
import { effectiveTransport, isAutomatable } from "./hosts";
import type { NetopsConfig } from "../types/netops";

export type TerminalTransport = "simulated" | "ssh" | "console";

export interface TerminalDevice {
  name: string;
  vendor: string;
  transport: TerminalTransport;
  /** Why a session can't be opened on it, or undefined when it can. */
  unavailable?: string;
}

export const TRANSPORT_LABEL: Record<TerminalTransport, string> = {
  simulated: "Simulated",
  ssh: "SSH",
  console: "Console",
};

/** Transports the dock can open a session over yet. */
const SUPPORTED: TerminalTransport[] = ["simulated"];

/** Every Device on the Topology, in canvas order; Nodes that aren't Devices
 *  (unmanaged switches, shapes) are left out. */
export function terminalDevices(nodes: { name: string; netops?: NetopsConfig }[]): TerminalDevice[] {
  const out: TerminalDevice[] = [];
  for (const n of nodes) {
    const netops = n.netops;
    if (!netops?.vendor || !n.name.trim()) continue;
    const transport: TerminalTransport = netops.simulated ? "simulated" : effectiveTransport(netops);
    out.push({ name: n.name, vendor: netops.vendor, transport, unavailable: unavailable(netops, transport) });
  }
  return out;
}

function unavailable(netops: NetopsConfig, transport: TerminalTransport): string | undefined {
  if (!isAutomatable(netops.vendor)) return "Diagram-only OS: nothing can connect to it";
  if (transport === "ssh" && !netops.mgmt_ip?.trim()) return "No management IP";
  if (transport === "console" && !netops.console_port) return "No console port";
  if (!SUPPORTED.includes(transport)) return `${TRANSPORT_LABEL[transport]} terminals are not available yet`;
  return undefined;
}

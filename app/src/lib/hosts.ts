import type { NetopsConfig, Transport } from "../types/netops";

/**
 * End hosts: Computers and Servers, as opposed to the network devices
 * between them. Shared by the editor, state check and the agent.
 */

/** Kinds that stand for an end host on the Topology. */
export const HOST_KINDS = ["computer", "server"];

/** Vendors that are host OSes rather than network OSes. */
export const HOST_VENDORS = ["linux", "windows", "vpcs"];

/** Vendors that can be drawn but not automated yet: no Operation may target
 *  them. Mirrors DIAGRAM_ONLY_VENDORS in the backend's vendors.py. */
export const DIAGRAM_ONLY_VENDORS = ["windows"];

/** Whether commands can be sent to a Device with this Vendor. */
export function isAutomatable(vendor: string | undefined): boolean {
  return !DIAGRAM_ONLY_VENDORS.includes(vendor ?? "");
}

/** OSes with no SSH server, reached over their console only. Mirrors
 *  CONSOLE_ONLY_VENDORS in the backend's vendors.py. */
export const CONSOLE_ONLY_VENDORS = ["vpcs"];

/** How commands reach a Device: its chosen transport, else the console for an
 *  OS with no SSH server, else SSH. The backend's topology.py defaults alike. */
export function effectiveTransport(netops: Pick<NetopsConfig, "vendor" | "transport">): Transport {
  return netops.transport ?? (CONSOLE_ONLY_VENDORS.includes(netops.vendor) ? "console" : "ssh");
}

/** Whether a Device is an End host: a host Kind, or a host OS on any Kind
 *  (a GNS3 import may draw a Linux host as a router). */
export function isEndHost(kind: string, vendor: string | undefined): boolean {
  return HOST_KINDS.includes(kind) || HOST_VENDORS.includes(vendor ?? "");
}

/** Host OSes that suit each host Kind. VPCS is a test PC, not a server. */
const KIND_HOST_VENDORS: Record<string, string[]> = {
  computer: ["linux", "windows", "vpcs"],
  server: ["linux", "windows"],
};

export interface VendorGroup {
  label: string;
  vendors: string[];
}

/** The OS dropdown for a Kind, in groups: the OSes that suit it first (host
 *  OSes for an End host, network OSes otherwise), then every other one. Nothing
 *  is hidden, so an unusual image can still be described. */
export function vendorGroupsForKind(vendors: string[], kind: string): VendorGroup[] {
  const hostFits = KIND_HOST_VENDORS[kind];
  const fits = hostFits ? (v: string) => hostFits.includes(v) : (v: string) => !HOST_VENDORS.includes(v);
  return [
    { label: hostFits ? "Host OS" : "Network OS", vendors: vendors.filter(fits) },
    { label: "Other OSes", vendors: vendors.filter((v) => !fits(v)) },
  ].filter((g) => g.vendors.length > 0);
}

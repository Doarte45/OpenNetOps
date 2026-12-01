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

/** Whether a Device is an End host: a host Kind, or a host OS on any Kind
 *  (a GNS3 import may draw a Linux host as a router). */
export function isEndHost(kind: string, vendor: string | undefined): boolean {
  return HOST_KINDS.includes(kind) || HOST_VENDORS.includes(vendor ?? "");
}

/** Vendors in dropdown order for a Kind: the OSes that fit it first (host
 *  OSes for an End host, network OSes otherwise), then the rest. Nothing is
 *  hidden, so an unusual image can still be described. */
export function vendorsForKind(vendors: string[], kind: string): string[] {
  const host = HOST_KINDS.includes(kind);
  const fits = (v: string) => v === "fake" || HOST_VENDORS.includes(v) === host;
  return [...vendors.filter(fits), ...vendors.filter((v) => !fits(v))];
}

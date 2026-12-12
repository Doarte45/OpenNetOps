/**
 * A device node's Kind and Device config as read from a saved `.onops` file,
 * brought up to date.
 *
 * Older files may name a Kind that no longer exists, or none at all, or use
 * the retired `fake` Vendor. All are resolved here so the rest of the editor
 * only sees current Kinds and Vendors.
 */

import { KINDS, isUnmanagedKind } from "../lib/kinds";
import { simulatedVendorFor } from "../lib/simulation";

interface SavedNetops {
  vendor: string;
  simulated?: boolean;
}

/** The Kind for a node saved before Kinds were stored, from its node_type.
 *  Earlier entries win (a `firewall` node is a Firewall, not an ASA). */
export function inferKindFromNodeType(nodeType: string | undefined): string {
  const match = KINDS.find((k) => k.nodeType === nodeType || k.legacyNodeTypes?.includes(nodeType ?? ""));
  return match?.kind ?? "router";
}

/** Bring a saved node's Kind and Device config up to date. */
export function migrateSavedKind<N extends SavedNetops>(
  kind: string,
  netops: N | undefined,
  templateName: string | null | undefined,
): { kind: string; netops: N | undefined } {
  const out = migrateVpcsKind(kind, netops, templateName);
  return { kind: out.kind, netops: migrateFake(out.kind, out.netops) };
}

/**
 * The `fake` Vendor (canned answers) is retired: a Simulated device replaces
 * it. Switches, hubs, clouds and NAT become unmanaged nodes, like GNS3's
 * built-ins; everything else becomes a simulated VPCS (End hosts) or VyOS.
 */
export function migrateFake<N extends SavedNetops>(kind: string, netops: N | undefined): N | undefined {
  if (netops?.vendor !== "fake") return netops;
  if (isUnmanagedKind(kind)) return undefined;
  return { ...netops, vendor: simulatedVendorFor(kind), simulated: true };
}

/**
 * VPCS used to be its own Kind; it is now the `vpcs` Vendor of a Computer.
 *
 * Those nodes were created with the `linux` Vendor by default, which a VPCS
 * can't run, so that becomes `vpcs`. The exception is a node linked to a GNS3
 * template that isn't a VPCS (the old Kind accepted any guest template): that
 * one really is a Linux host and keeps its Vendor.
 */
function migrateVpcsKind<N extends SavedNetops>(
  kind: string,
  netops: N | undefined,
  templateName: string | null | undefined,
): { kind: string; netops: N | undefined } {
  if (kind !== "vpcs") return { kind, netops };
  const realLinux = !!templateName && !/vpcs/i.test(templateName);
  if (netops?.vendor === "linux" && !realLinux) {
    return { kind: "computer", netops: { ...netops, vendor: "vpcs" } };
  }
  return { kind: "computer", netops };
}

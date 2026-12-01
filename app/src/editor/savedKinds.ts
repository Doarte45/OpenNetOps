/**
 * A device node's Kind as read from a saved `.onops` file, brought up to date.
 *
 * Older files may name a Kind that no longer exists, or none at all. Both are
 * resolved here so the rest of the editor only sees current Kinds.
 */

interface SavedNetops {
  vendor: string;
}

/** The Kind for a node saved before Kinds were stored, from its node_type. */
export function inferKindFromNodeType(nodeType: string | undefined): string {
  switch (nodeType) {
    case "ethernet_switch":
      return "switch";
    case "multilayer_switch":
      return "multilayer_switch";
    case "vpcs":
      return "computer";
    case "server":
      return "server";
    case "cloud":
      return "cloud";
    case "nat":
      return "nat";
    case "firewall":
      return "firewall";
    case "hub":
    case "ethernet_hub":
      return "hub";
    default:
      return "router";
  }
}

/**
 * VPCS used to be its own Kind; it is now the `vpcs` Vendor of a Computer.
 *
 * Those nodes were created with the `linux` Vendor by default, which a VPCS
 * can't run, so that becomes `vpcs`. The exception is a node linked to a GNS3
 * template that isn't a VPCS (the old Kind accepted any guest template): that
 * one really is a Linux host and keeps its Vendor.
 */
export function migrateSavedKind<N extends SavedNetops>(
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

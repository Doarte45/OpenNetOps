/**
 * Simulated devices: Devices the Simulator answers instead of a real
 * connection (see docs/adr/0001-network-simulator.md).
 */

import { isHostKind } from "./kinds";
import { vendorLabel } from "./vendors";

/** Vendors the Simulator can stand in for. Mirrors SIMULATED_VENDORS in the
 *  backend's sim/__init__.py. */
export const SIMULATED_VENDORS = ["vyos", "cisco_ios", "vpcs"];

/** Whether a Device with this Vendor may be marked simulated. */
export function canSimulate(vendor: string | undefined): boolean {
  return SIMULATED_VENDORS.includes(vendor ?? "");
}

/** The simulated Vendor that suits a Kind: a VPCS for an End host, VyOS for
 *  everything that routes. */
export function simulatedVendorFor(kind: string): string {
  return isHostKind(kind) ? "vpcs" : "vyos";
}

/** Why a Device can't be marked simulated, or null if it can. */
export function simulationRefusal(vendor: string | undefined, inGns3: boolean): string | null {
  if (inGns3) return "it lives in GNS3, so commands go to the GNS3 node";
  if (!canSimulate(vendor)) {
    const labels = SIMULATED_VENDORS.map(vendorLabel);
    const which = `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
    return `only ${which} can be simulated (this is ${vendor ? vendorLabel(vendor) : "no OS"})`;
  }
  return null;
}

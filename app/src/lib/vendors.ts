/** Human names for Vendors, shared by every list that shows an OS. */

const VENDOR_LABELS: Record<string, string> = {
  fake: "Simulated",
  linux: "Linux",
  windows: "Windows",
  cisco_ios: "Cisco IOS",
  cisco_xe: "Cisco IOS-XE",
  cisco_xr: "Cisco IOS-XR",
  cisco_nxos: "Cisco NX-OS",
  cisco_asa: "Cisco ASA",
  arista_eos: "Arista EOS",
  juniper_junos: "Juniper Junos",
  mikrotik_routeros: "MikroTik RouterOS",
  vyos: "VyOS",
  vpcs: "GNS3 VPCS",
  huawei_vrp: "Huawei VRP",
};

/** Human name for a Vendor id; unknown ones fall back to the id. */
export function vendorLabel(v: string): string {
  return VENDOR_LABELS[v] ?? v;
}

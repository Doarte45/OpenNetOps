import { vendorGroupsForKind } from "../lib/hosts";
import { canSimulate } from "../lib/simulation";
import { vendorLabel } from "../lib/vendors";
import { Select } from "../ui/Select";

/** The OS dropdown: the OSes that suit the node's Kind, then every other OS
 *  under its own heading. Whether the Device is simulated is set beside it. */
export function VendorSelect({
  vendors,
  kind,
  value,
  onChange,
}: {
  vendors: string[];
  kind: string;
  value: string;
  onChange(vendor: string): void;
}) {
  return (
    <Select
      value={value}
      onChange={onChange}
      placeholder="Choose the OS…"
      ariaLabel="Vendor / OS"
      items={vendorGroupsForKind(vendors, kind).map((g) => ({
        group: g.label,
        options: g.vendors.map((v) => ({
          value: v,
          label: vendorLabel(v),
          hint: canSimulate(v) ? "can be simulated" : undefined,
        })),
      }))}
    />
  );
}

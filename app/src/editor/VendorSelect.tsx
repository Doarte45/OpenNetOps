import { vendorGroupsForKind } from "../lib/hosts";
import { vendorLabel } from "../lib/vendors";

/** The OS dropdown: Simulated first, then the OSes that suit the node's Kind,
 *  then every other OS under its own heading. */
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
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {!value && <option value="">Choose the OS…</option>}
      {vendors.includes("fake") && <option value="fake">{vendorLabel("fake")}</option>}
      {vendorGroupsForKind(vendors, kind).map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.vendors.map((v) => (
            <option key={v} value={v}>
              {vendorLabel(v)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

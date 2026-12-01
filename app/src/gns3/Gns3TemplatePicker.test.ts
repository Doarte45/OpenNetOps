import { describe, expect, it } from "vitest";
import type { Gns3Template } from "../lib/sidecar";
import { templatesForKind } from "./Gns3TemplatePicker";

describe("template picking", () => {
  it("puts the exact kind first and keeps Cloud/NAT out of PCs", () => {
    const t = (name: string, category: string, template_type: string, kind: string): Gns3Template => ({
      template_id: name, name, category, template_type, kind, builtin: false, vendor: null, vendor_reason: "",
    });
    const list = [
      t("Alpine", "guest", "qemu", "computer"),
      t("Cloud", "guest", "cloud", "cloud"),
      t("VPCS", "guest", "vpcs", "vpcs"),
      t("VyOS", "router", "qemu", "router"),
    ];
    expect(templatesForKind(list, "vpcs").map((x) => x.name)).toEqual(["VPCS", "Alpine"]);
    expect(templatesForKind(list, "computer").map((x) => x.name)).toEqual(["Alpine", "VPCS"]);
    expect(templatesForKind(list, "cloud").map((x) => x.name)).toEqual(["Cloud"]);
  });
});

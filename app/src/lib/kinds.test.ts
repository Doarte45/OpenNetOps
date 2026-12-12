import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Gns3Template } from "./sidecar";
import {
  KINDS,
  isHostKind,
  isUnmanagedKind,
  kindInfo,
  templatesForKind,
} from "./kinds";

describe("template picking", () => {
  it("puts the exact kind first and keeps Cloud/NAT out of PCs", () => {
    const t = (name: string, category: string, template_type: string, kind: string): Gns3Template => ({
      template_id: name, name, category, template_type, kind, builtin: false, vendor: null, vendor_reason: "",
    });
    const list = [
      t("Alpine", "guest", "qemu", "computer"),
      t("Cloud", "guest", "cloud", "cloud"),
      t("VPCS", "guest", "vpcs", "computer"),
      t("VyOS", "router", "qemu", "router"),
    ];
    expect(templatesForKind(list, "computer").map((x) => x.name)).toEqual(["Alpine", "VPCS"]);
    expect(templatesForKind(list, "cloud").map((x) => x.name)).toEqual(["Cloud"]);
  });
});

describe("the Kind registry", () => {
  it("makes a Laptop a Computer by another icon", () => {
    const laptop = kindInfo("laptop")!;
    const computer = kindInfo("computer")!;
    expect(laptop.hostVendors).toEqual(computer.hostVendors);
    expect([laptop.defaultVendor, laptop.simulated]).toEqual([computer.defaultVendor, computer.simulated]);
  });

  it("draws phones, printers and IoT devices as unmanaged End hosts", () => {
    for (const kind of ["ip_phone", "printer", "iot"]) {
      expect(isHostKind(kind), kind).toBe(true);
      expect(isUnmanagedKind(kind), kind).toBe(true);
      expect(kindInfo(kind)?.defaultVendor, kind).toBeNull();
    }
  });

  it("knows which Kinds are End hosts and which are usually unmanaged", () => {
    expect(isHostKind("server")).toBe(true);
    expect(isHostKind("router")).toBe(false);
    expect(isUnmanagedKind("hub")).toBe(true);
    expect(isUnmanagedKind("multilayer_switch")).toBe(false);
  });
});

describe("the backend's copies", () => {
  const backend = (file: string) =>
    readFileSync(fileURLToPath(new URL(`../../../backend/opennetops_backend/${file}`, import.meta.url)), "utf8");
  const quoted = (text: string) => [...text.matchAll(/"(\w+)"/g)].map((m) => m[1]);

  it("bridges the same Kinds in the Simulator", () => {
    const line = backend("sim/__init__.py").match(/^BRIDGE_KINDS = \{(.*)\}$/m);
    expect(line).not.toBeNull();
    const bridges = KINDS.filter((k) => k.bridges).map((k) => k.kind);
    expect(quoted(line![1]).sort()).toEqual(bridges.sort());
  });

  it("imports GNS3 nodes only as Kinds the app knows", () => {
    const src = backend("gns3_nodes.py");
    const start = src.indexOf("_DIRECT_KINDS = {");
    const end = src.indexOf("\n\n\n", src.indexOf("def kind_for"));
    const body = src.slice(start, end === -1 ? undefined : end);
    // Dict values and `return "kind"` lines name Kinds; dict keys and symbol
    // fragments ("pc", "laptop") are GNS3 names.
    const named = [
      ...[...body.matchAll(/:\s*"(\w+)"/g)].map((m) => m[1]),
      ...[...body.matchAll(/return "(\w+)"/g)].map((m) => m[1]),
    ];
    expect(named.length).toBeGreaterThan(5);
    for (const kind of named) expect(kindInfo(kind), kind).toBeDefined();
  });
});

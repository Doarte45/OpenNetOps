import { describe, expect, it } from "vitest";
import type { OnopsLink, OnopsNode } from "../editor/topologyStore";
import { interfaceMatches, parseEntityHref, resolveEntity } from "./entityRefs";

const dev = (id: string, name: string, ip = ""): OnopsNode => ({
  id,
  name,
  kind: "router",
  node_type: "router",
  x: 0,
  y: 0,
  netops: { vendor: "cisco_ios", mgmt_ip: ip },
});

const nodes: OnopsNode[] = [
  dev("n1", "r1", "10.0.0.1"),
  dev("n2", "r2", "10.0.0.2"),
  dev("n3", "Core Switch", "10.0.0.3"),
  { id: "t1", name: "r3", kind: "text", node_type: "text", x: 0, y: 0, shape: { kind: "text", width: 1, height: 1 } },
];
const links: OnopsLink[] = [
  { id: "e1", source: "n1", target: "n2", source_interface: "GigabitEthernet0/1", target_interface: "GigabitEthernet0/0" },
];

describe("parseEntityHref", () => {
  it("parses each kind", () => {
    expect(parseEntityHref("onops://device/r1")).toEqual({ kind: "device", name: "r1" });
    expect(parseEntityHref("onops://link/r1/r2")).toEqual({ kind: "link", a: "r1", b: "r2" });
    expect(parseEntityHref("onops://interface/r1/Gi0/1")).toEqual({ kind: "interface", device: "r1", iface: "Gi0/1" });
    expect(parseEntityHref("onops://ip/10.0.0.1")).toEqual({ kind: "ip", ip: "10.0.0.1" });
  });

  it("decodes percent-encoded names", () => {
    expect(parseEntityHref("onops://device/Core%20Switch")).toEqual({ kind: "device", name: "Core Switch" });
  });

  it("rejects other schemes and malformed refs", () => {
    expect(parseEntityHref("https://example.com")).toBeNull();
    expect(parseEntityHref("onops://device/")).toBeNull();
    expect(parseEntityHref("onops://link/r1")).toBeNull();
    expect(parseEntityHref("onops://vlan/10")).toBeNull();
    expect(parseEntityHref(undefined)).toBeNull();
  });
});

describe("interfaceMatches", () => {
  it("accepts exact and abbreviated names", () => {
    expect(interfaceMatches("GigabitEthernet0/1", "GigabitEthernet0/1")).toBe(true);
    expect(interfaceMatches("GigabitEthernet0/1", "gi0/1")).toBe(true);
    expect(interfaceMatches("ge-0/0/0", "ge-0/0/0")).toBe(true);
  });

  it("rejects different numbering or prefixes", () => {
    expect(interfaceMatches("GigabitEthernet0/1", "Gi0/2")).toBe(false);
    expect(interfaceMatches("GigabitEthernet0/1", "Fa0/1")).toBe(false);
    expect(interfaceMatches("GigabitEthernet0/1", "0/1")).toBe(false);
    expect(interfaceMatches(undefined, "Gi0/1")).toBe(false);
  });
});

describe("resolveEntity", () => {
  it("selects a device by name, case-insensitively", () => {
    expect(resolveEntity({ kind: "device", name: "R1" }, nodes, links)).toEqual({
      selection: [{ kind: "node", id: "n1" }],
      focus: ["n1"],
    });
  });

  it("ignores annotations that share a name", () => {
    expect(resolveEntity({ kind: "device", name: "r3" }, nodes, links)).toBeNull();
  });

  it("finds a link in either direction", () => {
    const r = resolveEntity({ kind: "link", a: "r2", b: "r1" }, nodes, links);
    expect(r?.selection).toEqual([{ kind: "edge", id: "e1" }]);
    expect(r?.focus).toEqual(["n1", "n2"]);
  });

  it("returns null when there's no link between the devices", () => {
    expect(resolveEntity({ kind: "link", a: "r1", b: "Core Switch" }, nodes, links)).toBeNull();
  });

  it("resolves an interface to its link from either end", () => {
    expect(resolveEntity({ kind: "interface", device: "r1", iface: "Gi0/1" }, nodes, links)?.selection)
      .toEqual([{ kind: "edge", id: "e1" }]);
    expect(resolveEntity({ kind: "interface", device: "r2", iface: "Gi0/0" }, nodes, links)?.selection)
      .toEqual([{ kind: "edge", id: "e1" }]);
  });

  it("falls back to the device for an unwired interface", () => {
    expect(resolveEntity({ kind: "interface", device: "r1", iface: "Gi0/5" }, nodes, links)?.selection)
      .toEqual([{ kind: "node", id: "n1" }]);
  });

  it("resolves a management IP, ignoring a prefix length", () => {
    expect(resolveEntity({ kind: "ip", ip: "10.0.0.2/24" }, nodes, links)?.selection)
      .toEqual([{ kind: "node", id: "n2" }]);
    expect(resolveEntity({ kind: "ip", ip: "10.9.9.9" }, nodes, links)).toBeNull();
  });
});

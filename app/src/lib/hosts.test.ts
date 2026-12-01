import { describe, expect, it } from "vitest";
import { isEndHost, vendorsForKind } from "./hosts";

describe("isEndHost", () => {
  it("counts host Kinds and host OSes", () => {
    expect(isEndHost("server", "vyos")).toBe(true);
    expect(isEndHost("computer", undefined)).toBe(true);
    expect(isEndHost("router", "linux")).toBe(true);
    expect(isEndHost("router", "vyos")).toBe(false);
  });
});

describe("vendorsForKind", () => {
  const vendors = ["fake", "cisco_ios", "vyos", "linux", "vpcs"];
  it("lists host OSes first for an End host, hiding nothing", () => {
    expect(vendorsForKind(vendors, "server")).toEqual(["fake", "linux", "vpcs", "cisco_ios", "vyos"]);
  });
  it("lists network OSes first for a network device", () => {
    expect(vendorsForKind(vendors, "router")).toEqual(["fake", "cisco_ios", "vyos", "linux", "vpcs"]);
  });
});

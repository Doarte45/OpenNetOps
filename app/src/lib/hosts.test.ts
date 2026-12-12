import { describe, expect, it } from "vitest";
import { effectiveTransport, isAutomatable, isEndHost, vendorGroupsForKind } from "./hosts";

describe("isEndHost", () => {
  it("counts host Kinds and host OSes", () => {
    expect(isEndHost("server", "vyos")).toBe(true);
    expect(isEndHost("computer", undefined)).toBe(true);
    expect(isEndHost("router", "linux")).toBe(true);
    expect(isEndHost("router", "vyos")).toBe(false);
  });
});

describe("isAutomatable", () => {
  it("is false only for diagram-only OSes", () => {
    expect(isAutomatable("windows")).toBe(false);
    expect(isAutomatable("linux")).toBe(true);
    expect(isAutomatable(undefined)).toBe(true);
  });
});

describe("vendorGroupsForKind", () => {
  const vendors = ["cisco_ios", "vyos", "linux", "vpcs", "windows"];
  it("groups host OSes first for a Computer, hiding nothing", () => {
    expect(vendorGroupsForKind(vendors, "computer")).toEqual([
      { label: "Host OS", vendors: ["linux", "vpcs", "windows"] },
      { label: "Other OSes", vendors: ["cisco_ios", "vyos"] },
    ]);
  });
  it("leaves VPCS out of a Server's host OSes", () => {
    expect(vendorGroupsForKind(vendors, "server")).toEqual([
      { label: "Host OS", vendors: ["linux", "windows"] },
      { label: "Other OSes", vendors: ["cisco_ios", "vyos", "vpcs"] },
    ]);
  });
  it("puts no OS first for a printer, and still offers them all", () => {
    expect(vendorGroupsForKind(vendors, "printer")).toEqual([{ label: "Other OSes", vendors }]);
  });
  it("groups network OSes first for a network device", () => {
    expect(vendorGroupsForKind(vendors, "router")).toEqual([
      { label: "Network OS", vendors: ["cisco_ios", "vyos"] },
      { label: "Other OSes", vendors: ["linux", "vpcs", "windows"] },
    ]);
  });
});

describe("effectiveTransport", () => {
  it("defaults to the console for an OS with no SSH server, else SSH", () => {
    expect(effectiveTransport({ vendor: "vpcs" })).toBe("console");
    expect(effectiveTransport({ vendor: "vyos" })).toBe("ssh");
    expect(effectiveTransport({ vendor: "vyos", transport: "console" })).toBe("console");
  });
});

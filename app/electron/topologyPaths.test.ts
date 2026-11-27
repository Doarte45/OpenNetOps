import { describe, expect, it } from "vitest";
import { ApprovedTopologyPaths, isNetworkPath, isOnopsPath } from "./topologyPaths";

describe("ApprovedTopologyPaths", () => {
  it("only approves paths that were added", () => {
    const set = new ApprovedTopologyPaths("linux");
    set.add("/home/u/lab.onops");
    expect(set.has("/home/u/lab.onops")).toBe(true);
    expect(set.has("/home/u/other.onops")).toBe(false);
    expect(set.has("/etc/passwd")).toBe(false);
  });

  it("ignores non-.onops and null paths", () => {
    const set = new ApprovedTopologyPaths("linux");
    set.add("/etc/passwd");
    set.add(null);
    set.add(undefined);
    expect(set.has("/etc/passwd")).toBe(false);
  });

  it("approves a .onops on a network share opened through a dialog", () => {
    // Chats/operations for it must still save; openPath rejects UNC itself.
    const set = new ApprovedTopologyPaths("win32");
    set.add("\\\\fileserver\\labs\\campus.onops");
    expect(set.allowsBinding("\\\\fileserver\\labs\\campus.onops")).toBe(true);
  });

  it("compares case-insensitively on Windows only", () => {
    const win = new ApprovedTopologyPaths("win32");
    win.add("C:\\Labs\\Lab.onops");
    expect(win.has("c:\\labs\\lab.ONOPS")).toBe(true);
    const posix = new ApprovedTopologyPaths("linux");
    posix.add("/Labs/Lab.onops");
    expect(posix.has("/labs/lab.onops")).toBe(false);
  });

  it("allows binding to null or an approved path", () => {
    const set = new ApprovedTopologyPaths("linux");
    set.add("/a.onops");
    expect(set.allowsBinding(null)).toBe(true);
    expect(set.allowsBinding("/a.onops")).toBe(true);
    expect(set.allowsBinding("/b.onops")).toBe(false);
  });
});

describe("path helpers", () => {
  it("detects .onops and network paths", () => {
    expect(isOnopsPath("x.ONOPS")).toBe(true);
    expect(isOnopsPath("x.gns3")).toBe(false);
    expect(isOnopsPath(5)).toBe(false);
    expect(isNetworkPath("\\\\host\\share")).toBe(true);
    expect(isNetworkPath("/home/a")).toBe(false);
  });
});

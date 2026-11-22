import { describe, expect, it } from "vitest";
import { normalizeGns3Url, sameGns3Server } from "./gns3Url";

describe("normalizeGns3Url", () => {
  it.each([
    ["10.0.0.5", "http://10.0.0.5:3080"],
    ["10.0.0.5:3080", "http://10.0.0.5:3080"],
    ["http://10.0.0.5:80/", "http://10.0.0.5:80"],
    ["HTTPS://Gns3.Lab:443/v2", "https://gns3.lab:443"],
    ["http://user:pw@host:99/p", "http://host:99"],
    ["::1", "http://[::1]:3080"],
    ["[::1]:3081", "http://[::1]:3081"],
    ["http://[FE80::1]", "http://[fe80::1]:3080"],
  ])("%s -> %s", (raw, want) => {
    expect(normalizeGns3Url(raw)).toBe(want);
  });

  it.each(["", "   ", "ftp://x", "file:///etc/passwd", "http://h:abc", "http://h:70000", "http://[::1"])(
    "rejects %j",
    (raw) => {
      expect(normalizeGns3Url(raw)).toBeNull();
    },
  );
});

describe("sameGns3Server", () => {
  it("matches a typed address against the saved normalized one", () => {
    expect(sameGns3Server("10.0.0.5", "http://10.0.0.5:3080")).toBe(true);
    expect(sameGns3Server("10.0.0.5:3081", "http://10.0.0.5:3080")).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const userData = mkdtempSync(join(tmpdir(), "onops-locator-"));
vi.mock("electron", () => ({ app: { getPath: () => userData } }));

const { cliLocator, olderThan } = await import("./cliLocator");

const posix = process.platform !== "win32";
const exe = posix ? "tool" : "tool.exe";

/** A directory holding a stand-in `tool` that prints `output` (a shell
 *  script, so the tests that run it are skipped on Windows). */
function fakeInstall(output: string): string {
  const dir = mkdtempSync(join(tmpdir(), "onops-tool-"));
  const p = join(dir, exe);
  writeFileSync(p, `#!/bin/sh\necho "${output}"\n`);
  chmodSync(p, 0o755);
  return dir;
}

function locator(defaults: string[] = []) {
  return cliLocator({
    harness: "codex",
    name: "Tool",
    installName: "Tool CLI (tool)",
    installUrl: "https://example.test/install",
    exe,
    defaultLocations: () => defaults,
    parseVersion: (out) => /tool (\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null,
    outdated: (v) => olderThan(v, "1.2.0"),
    testedVersion: "1.2.0",
  });
}

describe("olderThan", () => {
  it("compares x.y.z numerically", () => {
    expect(olderThan("1.9.0", "1.10.0")).toBe(true);
    expect(olderThan("1.10.0", "1.9.0")).toBe(false);
    expect(olderThan("1.2.0", "1.2.0")).toBe(false);
    expect(olderThan("1.2", "1.2.1")).toBe(true);
  });
});

describe("cliLocator", () => {
  const savedPath = process.env.PATH;
  let empty: string;
  beforeEach(() => {
    empty = mkdtempSync(join(tmpdir(), "onops-empty-"));
    process.env.PATH = empty;
  });
  afterEach(() => {
    process.env.PATH = savedPath;
    rmSync(empty, { recursive: true, force: true });
  });

  it("reports missing with every place it looked, and says so in require()", async () => {
    const l = locator([join(empty, "default", exe)]);
    await l.writeConfiguredPath(null);
    const status = await l.status(true);
    expect(status).toEqual({ state: "missing", searched: [join(empty, exe), join(empty, "default", exe)] });
    await expect(l.require()).rejects.toThrow(
      "Tool CLI (tool) isn't installed (or couldn't be found). Install it from https://example.test/install.",
    );
  });

  it.skipIf(!posix)("finds it on PATH, reads its version and flags an old one", async () => {
    const dir = fakeInstall("tool 1.1.0");
    process.env.PATH = dir;
    const l = locator();
    await l.writeConfiguredPath(null);
    expect(await l.status(true)).toEqual({ state: "ok", path: join(dir, exe), version: "1.1.0", tested: "1.2.0", source: "path", outdated: true });
    expect(await l.require()).toBe(join(dir, exe));
  });

  it.skipIf(!posix)("uses a configured path even when it's broken, and caches only a working one", async () => {
    const good = fakeInstall("tool 1.3.0");
    process.env.PATH = good;
    const bad = fakeInstall("something else");
    const l = locator();
    await l.writeConfiguredPath(join(bad, exe));
    const status = await l.status();
    expect(status).toMatchObject({ state: "invalid", path: join(bad, exe), source: "configured" });
    expect(status.state === "invalid" && status.error).toMatch(/unexpected --version output: something else/);
    await expect(l.require()).rejects.toThrow(`Tool at ${join(bad, exe)} didn't run:`);

    await l.writeConfiguredPath(null);
    const ok = await l.status();
    expect(ok).toMatchObject({ state: "ok", source: "path", outdated: false });
    // Cached: a vanished install isn't noticed until a forced check.
    rmSync(good, { recursive: true, force: true });
    expect(await l.status()).toBe(ok);
    expect((await l.status(true)).state).toBe("missing");
  });

  it("reports a configured path that doesn't exist as not found", async () => {
    const l = locator();
    await l.writeConfiguredPath(join(empty, "nope", exe));
    expect(await l.status(true)).toMatchObject({ state: "invalid", source: "configured", error: "File not found." });
    await l.writeConfiguredPath(null);
  });

  it("stores a picked file as is when the harness has no npm shim", () => {
    expect(locator().pathToStore("C:\\tools\\tool.cmd")).toBe("C:\\tools\\tool.cmd");
  });
});

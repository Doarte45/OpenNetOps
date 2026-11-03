import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const userData = mkdtempSync(join(tmpdir(), "onops-cli-"));
vi.mock("electron", () => ({ app: { getPath: () => userData } }));

const { claudeCliStatus, writeConfiguredPath } = await import("./claudeCli");

const exe = process.platform === "win32" ? "claude.exe" : "claude";

/** A directory holding a stand-in `claude` that prints `output`. It's a
 *  shell script, so the tests that run it are skipped on Windows. */
function fakeInstall(output: string): string {
  const dir = mkdtempSync(join(tmpdir(), "onops-bin-"));
  const p = join(dir, exe);
  writeFileSync(p, `#!/bin/sh\necho "${output}"\n`);
  chmodSync(p, 0o755);
  return dir;
}

describe("claudeCliStatus", () => {
  // Restore keys one by one: reassigning process.env would detach it from
  // the real environment, which os.homedir() reads.
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  let emptyHome: string;

  beforeEach(() => {
    emptyHome = mkdtempSync(join(tmpdir(), "onops-home-"));
    process.env.HOME = emptyHome;
    process.env.USERPROFILE = emptyHome;
    writeConfiguredPath(null);
  });
  afterEach(() => {
    restore();
    rmSync(emptyHome, { recursive: true, force: true });
  });

  it("reports missing, listing where it looked, when nothing is installed", async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "onops-path-"));
    process.env.PATH = emptyDir;
    const status = await claudeCliStatus(true);
    expect(status.state).toBe("missing");
    if (status.state !== "missing") return;
    expect(status.searched).toContain(join(emptyDir, exe));
    expect(status.searched).toContain(join(emptyHome, ".local", "bin", exe));
  });

  it("reports a configured path that doesn't exist instead of silently auto-detecting", async () => {
    process.env.PATH = "";
    writeConfiguredPath(join(emptyHome, "nope", exe));
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", source: "configured" });
  });

  it.skipIf(process.platform === "win32")("finds an install on PATH and reads its version", async () => {
    process.env.PATH = `${fakeInstall("2.0.1 (Claude Code)")}:/bin:/usr/bin`;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "ok", version: "2.0.1", source: "path", outdated: true });
  });

  it.skipIf(process.platform === "win32")("rejects an executable that isn't Claude Code", async () => {
    process.env.PATH = `${fakeInstall("something else 1.0")}:/bin:/usr/bin`;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", source: "path" });
  });

  it("finds the native installer's default location when PATH misses it", async () => {
    // A real install, if this machine has one: the default location is under
    // the real home, so point HOME back at it and empty PATH.
    restore();
    const realInstall = join(homedir(), ".local", "bin", exe);
    if (!existsSync(realInstall)) return; // no native install on this machine
    process.env.PATH = process.platform === "win32" ? (process.env.SystemRoot ?? "") : "/bin:/usr/bin";
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "ok", path: realInstall, source: "default" });
  });
});

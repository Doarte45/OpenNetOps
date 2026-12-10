import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePortableMeta, PortableUpdater, swapScript, type PortableDeps } from "./portableUpdater";
import type { Updater } from "./updaterTypes";

describe("parsePortableMeta", () => {
  it("reads the fields release.yml writes", () => {
    const meta = parsePortableMeta("version: 0.3.0\r\npath: OpenNetOps-0.3.0-portable.exe\r\nsha512: 'abc=='\r\nsize: 12\r\n");
    expect(meta).toEqual({ version: "0.3.0", path: "OpenNetOps-0.3.0-portable.exe", sha512: "abc==" });
  });

  it.each([
    ["a missing hash", "version: 1.0.0\npath: a.exe\n"],
    ["a path outside the folder", "version: 1.0.0\npath: ..\\evil.exe\nsha512: x\n"],
    ["a path that isn't an .exe", "version: 1.0.0\npath: a.bat\nsha512: x\n"],
  ])("rejects %s", (_, text) => {
    expect(() => parsePortableMeta(text)).toThrow();
  });
});

describe("swapScript", () => {
  it("deletes the old .exe, then starts the new one, escaping % in paths", () => {
    const script = swapScript("C:\\Apps\\100%\\Old.exe", "C:\\Apps\\100%\\New.exe");
    expect(script).toContain('set "OLD=C:\\Apps\\100%%\\Old.exe"');
    expect(script).toContain('set "NEW=C:\\Apps\\100%%\\New.exe"');
    expect(script.indexOf('del "%OLD%"')).toBeLessThan(script.indexOf('start "" "%NEW%"'));
  });
});

const NEW_EXE = Buffer.from("new portable build");
const sha512 = (b: Buffer) => createHash("sha512").update(b).digest("base64");

describe("PortableUpdater", () => {
  let dir: string;
  let runDetached: ReturnType<typeof vi.fn<PortableDeps["runDetached"]>>;
  let deps: PortableDeps & { quit: ReturnType<typeof vi.fn<() => void>> };
  let checker: Pick<Updater, "autoDownload" | "autoInstallOnAppQuit" | "logger" | "checkForUpdates">;
  let served: Record<string, Buffer | string>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "portable-updater-"));
    writeFileSync(join(dir, "OpenNetOps-0.2.0-portable.exe"), "old");
    served = {
      "https://rel/v0.3.0/latest-portable.yml": `version: 0.3.0\npath: OpenNetOps-0.3.0-portable.exe\nsha512: ${sha512(NEW_EXE)}\n`,
      "https://rel/v0.3.0/OpenNetOps-0.3.0-portable.exe": NEW_EXE,
    };
    deps = {
      exePath: join(dir, "OpenNetOps-0.2.0-portable.exe"),
      assetsUrl: (v) => `https://rel/v${v}`,
      fetch: vi.fn(async (url: string) => {
        if (!(url in served)) return new Response("", { status: 404 });
        const body = served[url];
        return new Response(body, { headers: { "content-length": String(Buffer.byteLength(body)) } });
      }),
      tempDir: dir,
      runDetached: (runDetached = vi.fn<PortableDeps["runDetached"]>()),
      quit: vi.fn<() => void>(),
    };
    checker = {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      logger: null,
      checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: "0.3.0" } }) as never),
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("only uses the NSIS updater to check", async () => {
    const updater = new PortableUpdater(checker, deps);
    expect(checker.autoDownload).toBe(false);
    expect(checker.autoInstallOnAppQuit).toBe(false);
    await updater.checkForUpdates();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("downloads the offered .exe next to the old one, with progress", async () => {
    const updater = new PortableUpdater(checker, deps);
    const progress = vi.fn();
    updater.on("download-progress", progress);
    await updater.checkForUpdates();
    await expect(updater.downloadUpdate()).resolves.toEqual([join(dir, "OpenNetOps-0.3.0-portable.exe")]);
    expect(readFileSync(join(dir, "OpenNetOps-0.3.0-portable.exe"))).toEqual(NEW_EXE);
    expect(progress).toHaveBeenLastCalledWith({ percent: 100 });
  });

  it("won't download before a check offered a version", async () => {
    await expect(new PortableUpdater(checker, deps).downloadUpdate()).rejects.toThrow("check first");
  });

  it("skips the download when the verified .exe is already there", async () => {
    writeFileSync(join(dir, "OpenNetOps-0.3.0-portable.exe"), NEW_EXE);
    const updater = new PortableUpdater(checker, deps);
    await updater.checkForUpdates();
    await updater.downloadUpdate();
    expect(deps.fetch).toHaveBeenCalledTimes(1); // only latest-portable.yml
  });

  it("throws away a download whose hash doesn't match", async () => {
    served["https://rel/v0.3.0/OpenNetOps-0.3.0-portable.exe"] = Buffer.from("tampered");
    const updater = new PortableUpdater(checker, deps);
    await updater.checkForUpdates();
    await expect(updater.downloadUpdate()).rejects.toThrow("sha512 mismatch");
    expect(readdirSync(dir)).toEqual(["OpenNetOps-0.2.0-portable.exe"]);
  });

  it("rejects, rather than crashing main, when the file can't be written", async () => {
    // A directory where the download goes: EISDIR on every platform, like a
    // read-only or locked folder would fail.
    mkdirSync(join(dir, "OpenNetOps-0.3.0-portable.exe.download"));
    const updater = new PortableUpdater(checker, deps);
    await updater.checkForUpdates();
    await expect(updater.downloadUpdate()).rejects.toThrow();
    expect(existsSync(join(dir, "OpenNetOps-0.3.0-portable.exe"))).toBe(false);
  });

  it("stops and cleans up when cancelled", async () => {
    const updater = new PortableUpdater(checker, deps);
    await updater.checkForUpdates();
    await expect(updater.downloadUpdate({ cancelled: true })).rejects.toThrow("cancelled");
    expect(readdirSync(dir)).toEqual(["OpenNetOps-0.2.0-portable.exe"]);
  });

  it("doesn't quit when the swap script can't be started", async () => {
    const updater = new PortableUpdater(checker, deps);
    const errors = vi.fn();
    updater.on("error", errors);
    await updater.checkForUpdates();
    await updater.downloadUpdate();
    runDetached.mockImplementationOnce(() => {
      throw new Error("ENOENT cmd.exe");
    });
    updater.quitAndInstall();
    expect(errors).toHaveBeenCalledOnce();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it("installs by leaving the swap script running and quitting", async () => {
    const updater = new PortableUpdater(checker, deps);
    updater.quitAndInstall(); // nothing downloaded yet
    expect(deps.quit).not.toHaveBeenCalled();
    await updater.checkForUpdates();
    await updater.downloadUpdate();
    updater.quitAndInstall();
    const [command, args] = runDetached.mock.calls[0];
    expect(command).toBe("cmd.exe");
    const script = args[args.length - 1];
    expect(existsSync(script)).toBe(true);
    expect(readFileSync(script, "utf8")).toContain("OpenNetOps-0.3.0-portable.exe");
    expect(deps.quit).toHaveBeenCalledOnce();
  });
});

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUpdateStatus } from "../src/types/api";
import { createUpdateController, failureMessage, installFormat, RELEASES_URL, type CancelToken } from "./appUpdater";
import type { Updater } from "./updaterTypes";

vi.mock("electron", () => ({ app: {}, net: {}, shell: {} }));
vi.mock("electron-updater", () => ({}));

describe("installFormat", () => {
  it.each([
    ["the NSIS install", "win32", {}, "nsis"],
    ["the portable .exe", "win32", { PORTABLE_EXECUTABLE_FILE: "C:\\Apps\\OpenNetOps.exe" }, "portable"],
    ["the AppImage", "linux", { APPIMAGE: "/home/u/OpenNetOps.AppImage" }, "appimage"],
    ["the .deb", "linux", {}, "deb"],
    ["macOS (not built)", "darwin", {}, null],
    ["OPENNETOPS_DISABLE_UPDATES=1", "win32", { OPENNETOPS_DISABLE_UPDATES: "1" }, null],
  ] as const)("%s", (_, platform, env, format) => {
    expect(installFormat(platform, env)).toBe(format);
  });
});

class FakeUpdater extends EventEmitter {
  logger: Updater["logger"] = null;
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checkForUpdates = vi.fn(async (): Promise<unknown> => ({ isUpdateAvailable: true, updateInfo: { version: "0.3.0" } }));
  downloadUpdate = vi.fn(async (): Promise<unknown> => ["file"]);
  quitAndInstall = vi.fn();
}

class FakeToken implements CancelToken {
  cancelled = false;
  cancel() {
    this.cancelled = true;
  }
}

let fake: FakeUpdater;
let published: AppUpdateStatus[];
let tokens: FakeToken[];
function setup() {
  fake = new FakeUpdater();
  published = [];
  tokens = [];
  return createUpdateController(fake as unknown as Updater, (s) => published.push(s), {
    newToken: () => {
      const t = new FakeToken();
      tokens.push(t);
      return t;
    },
    installDelayMs: 0,
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("checking", () => {
  it("never downloads or installs on its own", () => {
    setup();
    expect(fake.autoDownload).toBe(false);
    expect(fake.autoInstallOnAppQuit).toBe(false);
  });

  it("offers a newer version", async () => {
    const c = setup();
    await expect(c.check()).resolves.toEqual({ outcome: "available", version: "0.3.0" });
    expect(c.status()).toEqual({ state: "available", version: "0.3.0" });
    expect(c.releaseUrl()).toBe(`${RELEASES_URL}/tag/v0.3.0`);
  });

  it("reports when the app is current", async () => {
    const c = setup();
    fake.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: "0.2.0" } });
    await expect(c.check()).resolves.toEqual({ outcome: "current" });
    expect(published).toEqual([]);
  });

  it("returns a failed check as one line", async () => {
    const c = setup();
    fake.checkForUpdates.mockRejectedValueOnce(new Error("HttpError: 404\nHeaders: {...}"));
    await expect(c.check()).resolves.toEqual({ outcome: "error", message: "HttpError: 404" });
  });

  it("doesn't check again mid-download", async () => {
    const c = setup();
    await c.check();
    let finish!: () => void;
    fake.downloadUpdate.mockReturnValueOnce(new Promise((r) => (finish = () => r(["f"]))));
    const downloading = c.download();
    await expect(c.check()).resolves.toEqual({ outcome: "available", version: "0.3.0" });
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1);
    finish();
    await downloading;
  });

  it("logs the updater's messages in one line", () => {
    setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.logger!.error("Error: HttpError: 404\n    at createHttpError");
    expect(log).toHaveBeenCalledWith("[updater] Error: HttpError: 404");
    log.mockRestore();
  });
});

describe("downloading", () => {
  it("reports progress, then ready", async () => {
    const c = setup();
    await c.check();
    fake.downloadUpdate.mockImplementationOnce(async () => {
      fake.emit("download-progress", { percent: 42.7 });
      return ["f"];
    });
    await c.download();
    expect(published.slice(1)).toEqual([
      { state: "downloading", version: "0.3.0", percent: 0 },
      { state: "downloading", version: "0.3.0", percent: 42 },
      { state: "ready", version: "0.3.0" },
    ]);
  });

  it("goes back to available when cancelled", async () => {
    const c = setup();
    await c.check();
    fake.downloadUpdate.mockImplementationOnce(async () => {
      c.cancelDownload();
      throw new Error("cancelled");
    });
    await c.download();
    expect(tokens[0].cancelled).toBe(true);
    expect(c.status()).toEqual({ state: "available", version: "0.3.0" });
  });

  it("fails with the reason, and can be retried", async () => {
    const c = setup();
    await c.check();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.downloadUpdate.mockRejectedValueOnce(new Error("net::ERR_CONNECTION_RESET\nstack"));
    await c.download();
    log.mockRestore();
    expect(c.status()).toEqual({ state: "failed", version: "0.3.0", message: "net::ERR_CONNECTION_RESET" });
    await c.download();
    expect(c.status()).toEqual({ state: "ready", version: "0.3.0" });
  });

  it("does nothing without an offered version", async () => {
    const c = setup();
    await c.download();
    expect(fake.downloadUpdate).not.toHaveBeenCalled();
  });
});

describe("failureMessage", () => {
  it("says what a checksum mismatch means instead of printing both hashes", () => {
    const e = new Error(`sha512 checksum mismatch, expected AAAA, got ${"x".repeat(88)}`);
    expect(failureMessage(e)).toBe("the download didn't match the release's checksum.");
    expect(failureMessage(new Error("OpenNetOps-0.3.0-portable.exe: sha512 mismatch"))).toBe(
      "the download didn't match the release's checksum.",
    );
  });

  it("cuts long messages to one short line", () => {
    const message = failureMessage(new Error(`${"a".repeat(200)}\nsecond line`));
    expect(message).toHaveLength(118);
    expect(message.endsWith("…")).toBe(true);
  });
});

describe("installing", () => {
  async function ready() {
    const c = setup();
    await c.check();
    await c.download();
    return c;
  }

  it("needs a downloaded update and the user's go-ahead", async () => {
    const c = setup();
    expect(c.install(() => true)).toBe(false);
    await c.check();
    await c.download();
    expect(c.install(() => false)).toBe(false);
    expect(c.status().state).toBe("ready");
  });

  it("reports installing, then quits and installs silently with a relaunch", async () => {
    const c = await ready();
    expect(c.install(() => true)).toBe(true);
    expect(c.status()).toEqual({ state: "installing", version: "0.3.0" });
    expect(fake.quitAndInstall).not.toHaveBeenCalled(); // the renderer paints first
    vi.runAllTimers();
    expect(fake.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it("fails when the installer reports an error (a cancelled password prompt)", async () => {
    const c = await ready();
    c.install(() => true);
    fake.quitAndInstall.mockImplementationOnce(() => fake.emit("error", new Error("pkexec: dismissed")));
    vi.runAllTimers();
    expect(c.status()).toEqual({ state: "failed", version: "0.3.0", message: "pkexec: dismissed" });
  });

  it("fails when quitAndInstall throws", async () => {
    const c = await ready();
    c.install(() => true);
    fake.quitAndInstall.mockImplementationOnce(() => {
      throw new Error("spawn EACCES");
    });
    vi.advanceTimersByTime(0);
    expect(c.status()).toEqual({ state: "failed", version: "0.3.0", message: "spawn EACCES" });
  });

  it("fails if the app is still running long after the install started", async () => {
    const c = await ready();
    c.install(() => true);
    vi.advanceTimersByTime(0);
    expect(c.status().state).toBe("installing");
    vi.advanceTimersByTime(15_000);
    expect(c.status()).toEqual({ state: "failed", version: "0.3.0", message: "the installer didn't start." });
  });

  it("doesn't give up on a slow shutdown once the app has started quitting", async () => {
    const c = await ready();
    c.install(() => true);
    vi.advanceTimersByTime(0);
    c.quitting(); // before-quit
    vi.advanceTimersByTime(60_000);
    expect(c.status().state).toBe("installing");
  });

  it("ignores errors outside an install (they come back as rejections)", async () => {
    const c = await ready();
    fake.emit("error", new Error("late"));
    expect(c.status().state).toBe("ready");
  });
});

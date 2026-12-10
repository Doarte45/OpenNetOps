import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateCheckOutcome } from "../types/api";
import { checkForUpdatesNow, setAutoCheck, useUpdates } from "./updateStore";

const { notify, notifyError } = vi.hoisted(() => ({ notify: vi.fn(), notifyError: vi.fn() }));
vi.mock("../ui/notify", () => ({ notify, notifyError }));

const check = vi.fn<() => Promise<UpdateCheckOutcome>>();
const setAuto = vi.fn(async () => {});
vi.stubGlobal("window", { api: { update: { check, setAuto } } });

beforeEach(() => {
  vi.clearAllMocks();
  useUpdates.setState({ dismissed: "0.3.0", checking: false });
});

describe("checkForUpdatesNow", () => {
  it("says when the app is up to date", async () => {
    check.mockResolvedValueOnce({ outcome: "current" });
    await checkForUpdatesNow();
    expect(notify).toHaveBeenCalledWith("OpenNetOps is up to date.");
    expect(useUpdates.getState().checking).toBe(false);
  });

  it("brings a dismissed notice back, and leaves the news to it", async () => {
    check.mockResolvedValueOnce({ outcome: "available", version: "0.3.0" });
    await checkForUpdatesNow();
    expect(useUpdates.getState().dismissed).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it("says why a check failed", async () => {
    check.mockResolvedValueOnce({ outcome: "error", message: "HttpError: 403" });
    await checkForUpdatesNow();
    expect(notifyError).toHaveBeenCalledWith("Couldn't check for updates: HttpError: 403");
  });
});

it("saves the automatic-check setting in main", async () => {
  await setAutoCheck(false);
  expect(setAuto).toHaveBeenCalledWith(false);
  expect(useUpdates.getState().settings.auto).toBe(false);
});

// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRuntimeStatus } from "../agent/runtimeStatusStore";
import { useThreadActivity } from "../agent/threads";
import { useTerminalDock } from "../lib/terminalDock";
import type { Api, AppUpdateStatus, InstallFormat } from "../types/api";
import { button, click, render, type Rendered } from "../ui/renderForTest";
import { UpdateNotice } from "./UpdateNotice";
import { useUpdates } from "./updateStore";

const confirmDialog = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../ui/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/notify")>()),
  confirmDialog,
}));

const never = () => new Promise<never>(() => {});
const update = {
  settings: vi.fn(never),
  setAuto: vi.fn(async () => {}),
  status: vi.fn(never),
  check: vi.fn(never),
  download: vi.fn(async () => {}),
  cancelDownload: vi.fn(async () => {}),
  install: vi.fn(async () => true),
  openRelease: vi.fn(async () => {}),
  onStatus: vi.fn(() => () => {}),
};
(window as unknown as { api: Pick<Api, "update"> }).api = { update };

let view: Rendered;
beforeEach(() => {
  vi.clearAllMocks();
  confirmDialog.mockResolvedValue(true);
  useUpdates.setState({ status: { state: "none" }, dismissed: null });
  useRuntimeStatus.setState({ byName: {} });
  useThreadActivity.setState({ live: null });
  useTerminalDock.setState({ tabs: [] });
  view = render(<UpdateNotice />);
});
afterEach(() => view.unmount());

async function show(status: AppUpdateStatus, format: InstallFormat = "nsis") {
  await act(async () => {
    useUpdates.setState((s) => ({ status, settings: { ...s.settings, enabled: true, format } }));
  });
}
const text = () => view.container.textContent;

describe("UpdateNotice", () => {
  it("shows nothing without an update", () => {
    expect(text()).toBe("");
  });

  it("downloads only when asked", async () => {
    await show({ state: "available", version: "0.3.0" });
    expect(text()).toContain("OpenNetOps 0.3.0 is available.");
    expect(update.download).not.toHaveBeenCalled();
    click(button("Update"));
    expect(update.download).toHaveBeenCalledOnce();
  });

  it("shows progress and can cancel", async () => {
    await show({ state: "downloading", version: "0.3.0", percent: 42 });
    expect(text()).toContain("Downloading OpenNetOps 0.3.0… 42%");
    click(button("Cancel"));
    expect(update.cancelDownload).toHaveBeenCalledOnce();
  });

  it("restarts by itself once downloaded, when nothing is running", async () => {
    await show({ state: "ready", version: "0.3.0" });
    expect(update.install).toHaveBeenCalledOnce();
    expect(confirmDialog).not.toHaveBeenCalled();
  });

  it("waits for a running operation, then lets the user restart (not by itself)", async () => {
    useRuntimeStatus.setState({ byName: { R1: "running" } });
    await show({ state: "ready", version: "0.3.0" });
    expect(update.install).not.toHaveBeenCalled();
    expect(text()).toContain("Wait for the running operation to finish first.");
    expect(button("Restart to update").disabled).toBe(true);
    await act(async () => useRuntimeStatus.setState({ byName: { R1: "success" } }));
    expect(button("Restart to update").disabled).toBe(false);
    expect(update.install).not.toHaveBeenCalled();
    await act(async () => click(button("Restart to update")));
    expect(update.install).toHaveBeenCalledOnce();
  });

  it("waits for the agent too", async () => {
    useThreadActivity.setState({ live: { sessionId: "t1", phase: "working" } });
    await show({ state: "ready", version: "0.3.0" });
    expect(update.install).not.toHaveBeenCalled();
    expect(text()).toContain("Wait for the agent to finish");
  });

  it("asks before disconnecting terminal sessions, and stays if declined", async () => {
    useTerminalDock.setState({ tabs: [{ id: "a", device: "R1", topologyPath: null, loadSeq: 0 }, { id: "b", device: "R2", topologyPath: null, loadSeq: 0 }] });
    confirmDialog.mockResolvedValueOnce(false);
    await show({ state: "ready", version: "0.3.0" });
    expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ message: "2 terminal sessions will be disconnected." }));
    expect(update.install).not.toHaveBeenCalled();
    expect(button("Restart to update").disabled).toBe(false);
  });

  it("explains the password prompt on a .deb install", async () => {
    await show({ state: "installing", version: "0.3.0" }, "deb");
    expect(text()).toBe("Enter your password to install OpenNetOps 0.3.0…");
  });

  it("offers a retry and the release page after a failure", async () => {
    await show({ state: "failed", version: "0.3.0", message: "sha512 checksum mismatch" });
    expect(text()).toContain("Updating to OpenNetOps 0.3.0 failed: sha512 checksum mismatch");
    click(button("Retry"));
    expect(update.download).toHaveBeenCalledOnce();
    click(button("Release page"));
    expect(update.openRelease).toHaveBeenCalledOnce();
  });

  it("stays dismissed for that version only", async () => {
    await show({ state: "available", version: "0.3.0" });
    click(view.container.querySelector<HTMLButtonElement>('[aria-label="Later"]')!);
    expect(text()).toBe("");
    await show({ state: "available", version: "0.3.1" });
    expect(text()).toContain("0.3.1");
  });

  it("can't be dismissed mid-download", async () => {
    await show({ state: "downloading", version: "0.3.0", percent: 5 });
    expect(view.container.querySelector('[aria-label="Later"]')).toBeNull();
  });
});

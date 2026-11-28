// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationHost } from "./NotificationHost";
import { confirmDialog, INFO_TOAST_MS, notify, notifyError, useNotifications } from "./notify";
import { button, click, render, type Rendered } from "./renderForTest";

let view: Rendered;
let trigger: HTMLButtonElement;
beforeEach(() => {
  trigger = document.createElement("button");
  trigger.textContent = "trigger";
  document.body.appendChild(trigger);
  trigger.focus();
  view = render(<NotificationHost />);
});
afterEach(() => {
  // Answer anything left open so the modal listeners come off.
  act(() => useNotifications.getState().confirms.forEach((c) => c.resolve(false)));
  act(() => useNotifications.setState({ toasts: [] }));
  view.unmount();
  trigger.remove();
  vi.useRealTimers();
});

/** Ask, let React render the dialog, and hand back the pending answer. */
function ask(opts: Parameters<typeof confirmDialog>[0] = { title: "Discard unsaved changes?" }) {
  let answer!: Promise<boolean>;
  act(() => {
    answer = confirmDialog(opts);
  });
  return answer;
}

function key(k: string, init: KeyboardEventInit = {}, target: EventTarget = document.activeElement ?? document.body) {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

const dialog = () => document.querySelector('[role="alertdialog"]');

describe("confirmDialog", () => {
  it("shows the title, message and labels", () => {
    void ask({ title: "Delete thread", message: "This cannot be undone.", confirmLabel: "Delete", danger: true });
    expect(dialog()?.textContent).toContain("Delete thread");
    expect(dialog()?.textContent).toContain("This cannot be undone.");
    expect(button("Delete").className).toContain("danger");
    expect(button("Cancel")).toBeTruthy();
  });

  it("resolves true on the confirm button and false on Cancel", async () => {
    const yes = ask();
    click(button("OK"));
    await expect(yes).resolves.toBe(true);
    const no = ask();
    click(button("Cancel"));
    await expect(no).resolves.toBe(false);
    expect(dialog()).toBeNull();
  });

  it("Enter confirms and Escape cancels", async () => {
    const yes = ask();
    key("Enter");
    await expect(yes).resolves.toBe(true);
    const no = ask();
    key("Escape");
    await expect(no).resolves.toBe(false);
  });

  it("Enter on a focused Cancel button cancels", async () => {
    const answer = ask();
    key("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(button("Cancel"));
    key("Enter");
    await expect(answer).resolves.toBe(false);
  });

  it("focuses the confirm button, keeps Tab inside, and returns focus afterwards", async () => {
    const answer = ask();
    expect(document.activeElement).toBe(button("OK"));
    key("Tab");
    expect(document.activeElement).toBe(button("Cancel"));
    key("Tab");
    expect(document.activeElement).toBe(button("OK"));
    key("Escape");
    await answer;
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps keys and clicks from reaching the app while open, from the moment it is asked", async () => {
    const appKeys = vi.fn();
    const appClicks = vi.fn();
    window.addEventListener("keydown", appKeys);
    trigger.addEventListener("click", appClicks);
    try {
      let answer!: Promise<boolean>;
      act(() => {
        answer = confirmDialog({ title: "Stop the agent?" });
        // Not rendered yet (act renders when this callback returns): a
        // repeated shortcut or click must not reach the app.
        expect(dialog()).toBeNull();
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", ctrlKey: true, bubbles: true }));
        trigger.click();
      });
      expect(appKeys).not.toHaveBeenCalled();
      expect(appClicks).not.toHaveBeenCalled();
      expect(dialog()).not.toBeNull();
      key("Delete");
      key("Escape");
      expect(appKeys).not.toHaveBeenCalled();
      await expect(answer).resolves.toBe(false);
      // Closed: the app hears keys again.
      key("x", {}, document.body);
      expect(appKeys).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("keydown", appKeys);
      trigger.removeEventListener("click", appClicks);
    }
  });

  it("shows dialogs asked while one is open in turn", async () => {
    const first = ask({ title: "First?" });
    const second = ask({ title: "Second?" });
    expect(dialog()?.textContent).toContain("First?");
    key("Enter");
    await expect(first).resolves.toBe(true);
    expect(dialog()?.textContent).toContain("Second?");
    key("Escape");
    await expect(second).resolves.toBe(false);
    expect(dialog()).toBeNull();
  });

  it("answers only once", async () => {
    const answer = ask();
    const pending = useNotifications.getState().confirms[0];
    act(() => {
      pending.resolve(true);
      pending.resolve(false);
    });
    await expect(answer).resolves.toBe(true);
  });
});

describe("toasts", () => {
  const toasts = () => [...document.querySelectorAll(".toast")];

  it("shows info as a status and errors as an alert", () => {
    act(() => {
      notify("Saved a copy.");
      notifyError("Failed to save: disk full");
    });
    const [info, error] = toasts();
    expect(info.getAttribute("role")).toBe("status");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.className).toContain("error");
    expect(error.textContent).toContain("Failed to save: disk full");
  });

  it("closes info toasts after a while, but keeps errors until dismissed", () => {
    vi.useFakeTimers();
    act(() => {
      notify("The agent is busy.");
      notifyError("Couldn't open file");
    });
    act(() => vi.advanceTimersByTime(INFO_TOAST_MS + 1));
    expect(toasts().map((t) => t.textContent)).toEqual(["Couldn't open file"]);
    click(document.querySelector<HTMLButtonElement>(".toast-close")!);
    expect(toasts()).toHaveLength(0);
  });

  it("does not stack copies of the same message", () => {
    act(() => {
      notify("The agent is busy.");
      notify("The agent is busy.");
    });
    expect(toasts()).toHaveLength(1);
  });
});

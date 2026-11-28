// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";
import { button, click, render, type Rendered } from "./renderForTest";

let shouldThrow = true;
let mounts = 0;
function Flaky({ label }: { label: string }) {
  mounts++;
  if (shouldThrow) throw new Error(`${label} exploded`);
  return <p>{label} ok</p>;
}

let view: Rendered | null = null;
let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  shouldThrow = true;
  mounts = 0;
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  view?.unmount();
  view = null;
  errorSpy.mockRestore();
});

describe("ErrorBoundary", () => {
  it("renders its children when nothing throws", () => {
    shouldThrow = false;
    view = render(
      <ErrorBoundary name="Chat panel">
        <Flaky label="chat" />
      </ErrorBoundary>,
    );
    expect(view.container.textContent).toBe("chat ok");
  });

  it("names the failed panel and shows the error message", () => {
    view = render(
      <ErrorBoundary name="Chat panel">
        <Flaky label="chat" />
      </ErrorBoundary>,
    );
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Chat panel stopped working");
    expect(alert?.textContent).toContain("chat exploded");
    expect(alert?.textContent).not.toContain("Reload window");
  });

  it("keeps sibling panels working when one crashes", () => {
    view = render(
      <>
        <ErrorBoundary name="Canvas">
          <Flaky label="canvas" />
        </ErrorBoundary>
        <ErrorBoundary name="Inspector">
          <p>inspector ok</p>
        </ErrorBoundary>
      </>,
    );
    expect(view.container.textContent).toContain("Canvas stopped working");
    expect(view.container.textContent).toContain("inspector ok");
  });

  it("logs the error with its component stack", () => {
    view = render(
      <ErrorBoundary name="Inspector">
        <Flaky label="inspector" />
      </ErrorBoundary>,
    );
    const ours = errorSpy.mock.calls.find((c: unknown[]) => c[0] === "[Inspector] crashed:");
    expect(ours).toBeDefined();
    expect((ours![1] as Error).message).toBe("inspector exploded");
    expect(String(ours![2])).toMatch(/Component stack:[\s\S]*Flaky/);
  });

  it("Reload panel remounts the children", () => {
    view = render(
      <ErrorBoundary name="State panel">
        <Flaky label="state" />
      </ErrorBoundary>,
    );
    const before = mounts;
    shouldThrow = false;
    click(button("Reload panel", view.container));
    expect(mounts).toBeGreaterThan(before);
    expect(view.container.textContent).toBe("state ok");
  });

  it("offers Reload window at the top level", () => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload } });
    try {
      view = render(
        <ErrorBoundary name="OpenNetOps" scope="window">
          <Flaky label="app" />
        </ErrorBoundary>,
      );
      click(button("Reload window", view.container));
      expect(reload).toHaveBeenCalledOnce();
      // Try again remounts in place, like Reload panel.
      shouldThrow = false;
      click(button("Try again", view.container));
      expect(view.container.textContent).toBe("app ok");
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });
});

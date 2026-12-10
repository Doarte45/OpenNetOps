// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { button, click, render } from "./renderForTest";
import { useStoredState } from "./useStoredState";

function Probe() {
  const [open, setOpen] = useStoredState("open", true);
  const [width] = useStoredState("width", 260);
  const [view] = useStoredState("view", "threads", ["threads", "devices"] as const);
  return (
    <button onClick={() => setOpen((v) => !v)}>
      {`${open} ${width} ${view}`}
    </button>
  );
}

beforeEach(() => localStorage.clear());

describe("useStoredState", () => {
  it("reads stored values back", () => {
    localStorage.setItem("opennetops.open", "false");
    localStorage.setItem("opennetops.width", "600");
    localStorage.setItem("opennetops.view", "devices");
    const r = render(<Probe />);
    expect(r.container.textContent).toBe("false 600 devices");
    r.unmount();
  });

  it("falls back on missing or invalid values", () => {
    localStorage.setItem("opennetops.width", "-3");
    localStorage.setItem("opennetops.view", "nonsense");
    const r = render(<Probe />);
    expect(r.container.textContent).toBe("true 260 threads");
    r.unmount();
  });

  it("stores changes", () => {
    const r = render(<Probe />);
    click(button("true 260 threads"));
    expect(localStorage.getItem("opennetops.open")).toBe("false");
    r.unmount();
  });

  it("keeps components using the same key in step", () => {
    const r = render(
      <>
        <Probe />
        <Probe />
      </>,
    );
    click(r.container.querySelectorAll("button")[0]!);
    expect([...r.container.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "false 260 threads",
      "false 260 threads",
    ]);
    r.unmount();
  });
});

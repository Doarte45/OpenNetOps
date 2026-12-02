// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { click, render } from "../ui/renderForTest";
import { ReadinessSummary } from "./ReadinessSummary";
import type { Readiness } from "./readiness";

const missing: Readiness = {
  status: "missing_credential",
  reasons: ["No credential selected — pick one below.", "Missing management IP — commands cannot connect."],
  issues: ["No credential selected — pick one below.", "Missing management IP — commands cannot connect."],
  operable: false,
};
const simulated: Readiness = { status: "simulated", reasons: ["Simulated — …"], issues: [], operable: true };

afterEach(() => localStorage.clear());

describe("ReadinessSummary", () => {
  it("starts as one line with the count, and opens the reasons on request", () => {
    const r = render(<ReadinessSummary readiness={missing} />);
    expect(r.container.textContent).toContain("Missing credential· 2 issues");
    expect(r.container.querySelector(".readiness-reasons")).toBeNull();
    click(r.container.querySelector("button")!);
    expect(r.container.querySelectorAll(".readiness-reasons li")).toHaveLength(2);
    r.unmount();
  });

  it("remembers being open for the next Device", () => {
    const first = render(<ReadinessSummary readiness={missing} />);
    click(first.container.querySelector("button")!);
    first.unmount();
    const next = render(<ReadinessSummary readiness={missing} />);
    expect(next.container.querySelector(".readiness-reasons")).not.toBeNull();
    next.unmount();
  });

  it("shows only the pill when there is nothing to fix", () => {
    const r = render(<ReadinessSummary readiness={simulated} />);
    expect(r.container.textContent).toBe("Simulated");
    expect(r.container.querySelector("button")).toBeNull();
    r.unmount();
  });
});

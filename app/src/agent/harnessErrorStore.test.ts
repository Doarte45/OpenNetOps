import { beforeEach, describe, expect, it } from "vitest";
import { useHarnessErrors } from "./harnessErrorStore";

beforeEach(() => useHarnessErrors.setState({ last: {} }));

describe("harnessErrorStore", () => {
  it("keeps only the latest error per harness, unseen", () => {
    const { record } = useHarnessErrors.getState();
    record("codex", "t1", "first");
    record("codex", "t2", "second");
    record("claude", "t3", "other");
    const { last } = useHarnessErrors.getState();
    expect(last.codex).toMatchObject({ threadId: "t2", message: "second", seen: false });
    expect(last.claude).toMatchObject({ threadId: "t3", message: "other", seen: false });
  });

  it("marks every error seen, and a new one is unseen again", () => {
    const s = useHarnessErrors.getState();
    s.record("codex", "t1", "boom");
    s.markAllSeen();
    expect(useHarnessErrors.getState().last.codex?.seen).toBe(true);
    useHarnessErrors.getState().record("codex", "t1", "again");
    expect(useHarnessErrors.getState().last.codex?.seen).toBe(false);
  });

  it("leaves the state alone when everything is already seen", () => {
    useHarnessErrors.getState().record("claude", "t1", "x");
    useHarnessErrors.getState().markAllSeen();
    const before = useHarnessErrors.getState().last;
    useHarnessErrors.getState().markAllSeen();
    expect(useHarnessErrors.getState().last).toBe(before);
  });
});

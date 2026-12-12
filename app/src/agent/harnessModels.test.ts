import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentHarness } from "../types/harness";
import type { ModelOption } from "./models";

const model = (id: string) => ({ id, name: id }) as ModelOption;
const ids = (list: ModelOption[] | undefined) => (list ?? []).map((m) => m.id);

/** settings.json per harness, as main keeps it. */
let saved: Partial<Record<AgentHarness, ModelOption[]>> = {};
const settings = {
  get: vi.fn(async (h: AgentHarness) => ({ favoriteModels: saved[h] })),
  setFavoriteModels: vi.fn(async (list: ModelOption[], h: AgentHarness) => {
    saved[h] = list;
  }),
  setSelectedModel: vi.fn(async () => {}),
};
vi.stubGlobal("window", { api: { settings } });

const setHarness = vi.fn();
vi.mock("./modelStore", () => ({
  useModels: { getState: () => ({ harness: "pi", toggleFavorite: vi.fn(), select: vi.fn() }) },
}));
vi.mock("./chatSessionStore", () => ({
  useChatSessions: { getState: () => ({ activeSessionId: "s1", setHarness }) },
}));
vi.mock("./cliStatusStore", () => ({ useCliStatus: { getState: () => ({ status: {} }) } }));

const { cachedFavorites, loadHarnessFavorites, pickHarnessModel, reopenTabFor, toggleHarnessFavorite } =
  await import("./harnessModels");

describe("other harnesses' favorites", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saved = {};
  });

  it("stars onto the saved list even before the popover has loaded it", async () => {
    saved.codex = [model("gpt-a")];
    await toggleHarnessFavorite("codex", model("gpt-b"));
    expect(ids(saved.codex)).toEqual(["gpt-a", "gpt-b"]);
    expect(ids(cachedFavorites("codex"))).toEqual(["gpt-a", "gpt-b"]);
  });

  it("keeps both of two quick toggles", async () => {
    saved.claude = [model("opus")];
    await Promise.all([
      toggleHarnessFavorite("claude", model("sonnet")),
      toggleHarnessFavorite("claude", model("opus")),
    ]);
    expect(ids(saved.claude)).toEqual(["sonnet"]);
  });

  it("drops a load that started before a toggle", async () => {
    saved.antigravity = [model("gem-a")];
    let release!: () => void;
    settings.get.mockImplementationOnce(async (h) => {
      const before = { favoriteModels: saved[h] };
      await new Promise<void>((r) => (release = r));
      return before;
    });
    const load = loadHarnessFavorites("antigravity");
    await toggleHarnessFavorite("antigravity", model("gem-b"));
    release();
    await load;
    expect(ids(cachedFavorites("antigravity"))).toEqual(["gem-a", "gem-b"]);
  });
});

describe("picking another harness's model", () => {
  it("saves it as that harness's selection, switches the thread, and reopens on that tab", async () => {
    const now = Date.now();
    await pickHarnessModel("codex", model("gpt-a"));
    expect(settings.setSelectedModel).toHaveBeenCalledWith(model("gpt-a"), "codex");
    expect(setHarness).toHaveBeenCalledWith("s1", "codex");
    expect(settings.setSelectedModel.mock.invocationCallOrder[0]).toBeLessThan(
      setHarness.mock.invocationCallOrder[0],
    );
    expect(reopenTabFor("s1", now)).toBe("codex");
    expect(reopenTabFor("s2", now)).toBeNull();
    expect(reopenTabFor("s1", now + 5000)).toBeNull();
  });

  it("doesn't switch when saving the selection fails", async () => {
    setHarness.mockClear();
    settings.setSelectedModel.mockRejectedValueOnce(new Error("disk full"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await pickHarnessModel("claude", model("opus"));
    expect(setHarness).not.toHaveBeenCalled();
  });
});

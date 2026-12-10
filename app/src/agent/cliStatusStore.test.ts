import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliStatus } from "../types/api";

const ok = (version: string): CliStatus => ({ state: "ok", path: "/bin/x", version, tested: "1.0.0", source: "path", outdated: false });
const missing: CliStatus = { state: "missing", searched: ["/bin/x"] };

function cliApi() {
  return { cliStatus: vi.fn(async () => missing), pickCliPath: vi.fn(async (): Promise<CliStatus | null> => null), useAutoDetect: vi.fn(async () => missing) };
}
const api = { claude: cliApi(), codex: cliApi(), antigravity: cliApi() };
const loadCatalog = vi.fn(async () => {});
vi.stubGlobal("window", { api });
vi.mock("./modelStore", () => ({
  useModels: { getState: () => ({ harness: "codex", loadCatalog }) },
}));

const { useCliStatus } = await import("./cliStatusStore");

describe("cliStatusStore", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps each harness's status apart and asks that harness's CLI", async () => {
    api.codex.cliStatus.mockResolvedValueOnce(ok("0.170.0"));
    await useCliStatus.getState().refresh("codex");
    await useCliStatus.getState().refresh("claude");
    const { status, checking } = useCliStatus.getState();
    expect(api.codex.cliStatus).toHaveBeenCalledWith(true);
    expect(status.codex).toEqual(ok("0.170.0"));
    expect(status.claude).toEqual(missing);
    expect(status.antigravity).toBeNull();
    expect(checking).toEqual({ claude: false, codex: false, antigravity: false });
  });

  it("loads the catalog when the showing harness's CLI turns up", async () => {
    // codex is already ok from the test above: no reload.
    api.codex.cliStatus.mockResolvedValueOnce(ok("0.171.0"));
    await useCliStatus.getState().refresh("codex");
    expect(loadCatalog).not.toHaveBeenCalled();
    // claude was missing, but a codex thread is showing.
    api.claude.pickCliPath.mockResolvedValueOnce(ok("2.1.317"));
    await useCliStatus.getState().locate("claude");
    expect(loadCatalog).not.toHaveBeenCalled();
    expect(useCliStatus.getState().status.claude).toEqual(ok("2.1.317"));
    // codex goes missing, then is found again while its thread shows.
    await useCliStatus.getState().refresh("codex");
    api.codex.cliStatus.mockResolvedValueOnce(ok("0.171.0"));
    await useCliStatus.getState().refresh("codex");
    expect(loadCatalog).toHaveBeenCalledTimes(1);
  });

  it("keeps the old status when the dialog is cancelled, and ignores a check already running", async () => {
    let release!: (s: CliStatus) => void;
    api.antigravity.useAutoDetect.mockReturnValueOnce(new Promise<CliStatus>((r) => (release = r)));
    const first = useCliStatus.getState().useAutoDetect("antigravity");
    await useCliStatus.getState().refresh("antigravity");
    expect(api.antigravity.cliStatus).not.toHaveBeenCalled();
    release(missing);
    await first;
    await useCliStatus.getState().locate("antigravity");
    expect(useCliStatus.getState().status.antigravity).toEqual(missing);
  });
});

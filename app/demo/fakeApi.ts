// The demo's stand-in for the preload bridge (electron/preload.ts): the same
// Api, with nothing behind it. Threads and the Operation history live in
// memory, the example Topology is bundled, and anything that needs the
// desktop is listed in `unavailable`, which the app hides or disables
// (src/lib/features.ts).
import type { Api, ChatSessionRecord, CliHarnessApi, CliStatus, OperationRecord } from "../src/types/api";
import type { ThemePreference } from "../src/types/theme";
import type { ModelOptionRecord } from "../src/lib/modelRecord";
import example from "../../samples/Setup.onops?raw";
import { DEMO_PORT } from "./fakeSidecar";

const EXAMPLE_PATH = "Setup.onops";
const unavailable = (what: string) => () => Promise.reject(new Error(`${what} isn't available in the demo`));
const noEvents = () => () => {};
const MISSING: CliStatus = { state: "missing", searched: [] };

/** The one "model" the chip shows: the scripted agent, honestly labelled. */
const DEMO_MODEL: ModelOptionRecord = { id: "demo/scripted", name: "Demo agent (scripted)", reasoning: false, vision: false };

function cliHarness<S extends unknown[], E extends unknown[], C>(): CliHarnessApi<S, E, C> {
  const no = unavailable("This agent");
  return {
    start: no,
    send: no,
    compact: no,
    interrupt: async () => {},
    configure: async () => {},
    close: async () => {},
    toolResult: async () => {},
    complete: async () => null,
    cliStatus: async () => MISSING,
    useAutoDetect: async () => MISSING,
    pickCliPath: async () => null,
    onEvent: noEvents,
    onToolCall: noEvents,
    onClosed: noEvents,
    onReset: noEvents,
  };
}

export function fakeApi(theme: ThemePreference): Api {
  const chats = new Map<string, ChatSessionRecord>();
  const operations = new Map<string, OperationRecord>();
  return {
    harness: {
      getDefault: async () => "pi",
      setDefault: async () => {},
      auth: async () => ({ state: "signedOut", detail: "Not available in the demo" }),
    },
    claude: cliHarness(),
    codex: cliHarness(),
    antigravity: cliHarness(),
    getSidecar: async () => ({ port: DEMO_PORT, token: "demo" }),
    openTopologyFile: async () => ({ path: EXAMPLE_PATH, contents: example, openId: 0 }),
    saveTopology: async () => null,
    saveTopologyAs: async () => null,
    topologyLoaded: () => {},
    resetTopologyPath: () => {},
    openExampleTopology: async () => ({ path: EXAMPLE_PATH, contents: example, openId: 0 }),
    openTopologyPath: async () => ({ path: EXAMPLE_PATH, contents: example, openId: 0 }),
    appInfo: async () => ({ version: "demo", logsDir: "", dataDir: "" }),
    openLogsFolder: async () => {},
    openDataFolder: async () => {},
    update: {
      settings: async () => ({ enabled: false, auto: false, format: null }),
      setAuto: async () => {},
      status: async () => ({ state: "none" }),
      check: async () => ({ outcome: "current" }),
      download: async () => {},
      cancelDownload: async () => {},
      install: async () => false,
      openRelease: async () => {},
      onStatus: noEvents,
    },
    theme: {
      getPreference: async () => theme,
      setPreference: async () => {},
    },
    pickCredPath: async () => null,
    rememberedCredPath: async () => null,
    unlockCreds: async () => ({ ok: false, error: "The Vault isn't available in the demo" }),
    chats: {
      list: async () => [...chats.values()],
      save: async (s) => void chats.set(s.id, s),
      remove: async (id) => void chats.delete(id),
      rebindPath: async () => {},
    },
    operations: {
      list: async () => [...operations.values()],
      save: async (r) => void operations.set(r.id, r),
      remove: async (id) => void operations.delete(id),
      rebindPath: async () => {},
    },
    settings: {
      get: async () => ({ selectedModel: DEMO_MODEL, favoriteModels: [DEMO_MODEL], thinkingLevel: "off" }),
      setSelectedModel: async () => {},
      setFavoriteModels: async () => {},
      setThinkingLevel: async () => {},
      getApiKeyStatus: async () => ({ hasKey: true }),
      setApiKey: async () => {},
      clearApiKey: async () => {},
    },
    models: {
      catalog: async () => ({ fetchedAt: 0, models: [] }),
    },
    gns3: {
      getProfile: async () => null,
      connect: unavailable("GNS3"),
      forget: async () => {},
    },
    onSidecarDown: noEvents,
    onSidecarRestarted: noEvents,
    onSidecarFailed: noEvents,
    setTopologyDirty: () => {},
    unavailable: ["files", "vault", "gns3", "terminal", "settings", "updates", "harnesses", "editing"],
  };
}

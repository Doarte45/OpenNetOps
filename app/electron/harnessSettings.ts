// Per-harness model settings and the default harness for new threads. Each
// harness keeps its own model picks: OpenRouter ids and a CLI's model ids
// don't mean anything to another harness.
//
// Every file here is a JsonStore (jsonStore.ts) under userData, so racing IPC
// calls are serialized and writes are atomic.

import type { IpcMain } from "electron";
import { join } from "node:path";
import { JsonStore } from "./jsonStore";
import type { ModelSettings } from "../src/types/api";
import { isAgentHarness, type AgentHarness } from "../src/types/harness";
import {
  isThinkingLevel,
  normalizeSettings,
  parseModelOption,
  parseModelOptions,
  THINKING_LEVELS,
  type SettingsDefaults,
} from "./modelSettings";

/** Calls that don't name a harness (older renderers) get pi/OpenRouter. */
export function harnessArg(v: unknown): AgentHarness {
  return isAgentHarness(v) ? v : "pi";
}

/** Settings and default-harness IPC. `defaultsFor` gives a harness's
 *  settings for a fresh install (none for pi). */
export function registerHarnessSettingsIpc(
  ipcMain: IpcMain,
  userDataDir: string,
  defaultsFor: (h: AgentHarness) => SettingsDefaults | undefined,
): void {
  // pi keeps settings.json; the others settings-<harness>.json.
  const settingsStores = new Map<AgentHarness, JsonStore<ModelSettings>>();
  const settingsStore = (h: AgentHarness): JsonStore<ModelSettings> => {
    let store = settingsStores.get(h);
    if (!store) {
      const file = h === "pi" ? "settings.json" : `settings-${h}.json`;
      store = new JsonStore<ModelSettings>(join(userDataDir, file), {
        fallback: () => normalizeSettings(null, defaultsFor(h)),
        parse: (raw) => normalizeSettings(raw, defaultsFor(h)),
        onCorrupt: (e) => console.warn(`[main] failed to parse ${file}; using defaults:`, e),
        indent: 2,
      });
      settingsStores.set(h, store);
    }
    return store;
  };
  const updateSettings = async (harness: unknown, change: (s: ModelSettings) => void) => {
    await settingsStore(harnessArg(harness)).update((s) => {
      change(s);
      return s;
    });
  };

  ipcMain.handle("settings:get", async (_e, harness: unknown): Promise<ModelSettings> => {
    return settingsStore(harnessArg(harness)).read();
  });

  ipcMain.handle("settings:setSelectedModel", async (_e, model: unknown, harness: unknown) => {
    const parsed = parseModelOption(model);
    if (!parsed) throw new Error("settings:setSelectedModel requires {id,name,reasoning}");
    await updateSettings(harness, (s) => (s.selectedModel = parsed));
  });

  ipcMain.handle("settings:setFavoriteModels", async (_e, models: unknown, harness: unknown) => {
    if (!Array.isArray(models) || models.some((m) => !parseModelOption(m))) {
      throw new Error("settings:setFavoriteModels requires an array of {id,name,reasoning}");
    }
    await updateSettings(harness, (s) => (s.favoriteModels = parseModelOptions(models)));
  });

  ipcMain.handle("settings:setThinkingLevel", async (_e, level: unknown, harness: unknown) => {
    if (!isThinkingLevel(level)) {
      throw new Error(`settings:setThinkingLevel requires one of ${THINKING_LEVELS.join("|")}`);
    }
    await updateSettings(harness, (s) => (s.thinkingLevel = level));
  });

  // Default harness for new threads. OPENNETOPS_HARNESS seeds it on a fresh
  // install; after that it follows the last harness the user picked.
  const env = process.env.OPENNETOPS_HARNESS;
  const seed: AgentHarness = isAgentHarness(env) ? env : "claude";
  const defaultHarnessStore = new JsonStore<{ default: AgentHarness }>(join(userDataDir, "harness.json"), {
    fallback: () => ({ default: seed }),
    parse: (raw) => {
      const d = raw && typeof raw === "object" ? (raw as { default?: unknown }).default : undefined;
      return { default: isAgentHarness(d) ? d : seed };
    },
    onCorrupt: (e) => console.warn("[main] failed to read harness.json:", e),
    indent: 2,
  });

  ipcMain.handle("harness:getDefault", async (): Promise<AgentHarness> => {
    return (await defaultHarnessStore.read()).default;
  });

  ipcMain.handle("harness:setDefault", async (_e, harness: unknown): Promise<void> => {
    if (!isAgentHarness(harness)) throw new Error("harness:setDefault requires claude|codex|antigravity|pi");
    await defaultHarnessStore.write({ default: harness });
  });
}

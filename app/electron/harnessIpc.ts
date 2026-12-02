// Agent harnesses: Claude Code through the Claude Agent SDK, Codex through
// `codex app-server`, Antigravity through `agy acp`, or pi-agent-core over
// OpenRouter. Each chat thread is bound to one when it's created
// (ChatSessionRecord.harness); this module keeps the default harness for new
// threads, the per-harness model settings, and the per-harness model catalog.
//
// Every file here is a JsonStore (jsonStore.ts) under userData, so racing IPC
// calls are serialized and writes are atomic.

import type { IpcMain } from "electron";
import { join } from "node:path";
import { antigravityCatalog, registerAntigravityIpc, stopAllAntigravitySessions } from "./antigravityHarness";
import { claudeCatalog, registerClaudeIpc, stopAllClaudeSessions } from "./claudeHarness";
import { codexCatalog, registerCodexIpc, stopAllCodexSessions } from "./codexHarness";
import { JsonStore } from "./jsonStore";
import type { CatalogModel, ModelSettings } from "../src/types/api";
import {
  ANTIGRAVITY_DEFAULTS,
  CLAUDE_DEFAULTS,
  CODEX_DEFAULTS,
  isThinkingLevel,
  normalizeSettings,
  parseModelOption,
  parseModelOptions,
  THINKING_LEVELS,
  type SettingsDefaults,
} from "./modelSettings";

export type Harness = "claude" | "codex" | "antigravity" | "pi";

export function isHarness(v: unknown): v is Harness {
  return v === "claude" || v === "codex" || v === "antigravity" || v === "pi";
}

/** Calls that don't name a harness (older renderers) get pi/OpenRouter. */
function harnessArg(v: unknown): Harness {
  return isHarness(v) ? v : "pi";
}

const DEFAULTS: Record<Harness, SettingsDefaults | undefined> = {
  claude: CLAUDE_DEFAULTS,
  codex: CODEX_DEFAULTS,
  antigravity: ANTIGRAVITY_DEFAULTS,
  pi: undefined,
};

interface CatalogSnapshot {
  fetchedAt: number;
  models: CatalogModel[];
}

/** Settings, default-harness and harness IPC. `piCatalog` serves the
 *  OpenRouter catalog that main.ts owns. */
export function registerHarnessIpc(
  ipcMain: IpcMain,
  userDataDir: string,
  piCatalog: (force: boolean) => Promise<CatalogSnapshot>,
): void {
  // Each harness keeps its own model picks: OpenRouter ids and Claude Code
  // aliases don't mean anything to the other one. pi keeps settings.json.
  const settingsStores = new Map<Harness, JsonStore<ModelSettings>>();
  const settingsStore = (h: Harness): JsonStore<ModelSettings> => {
    let store = settingsStores.get(h);
    if (!store) {
      const file = h === "pi" ? "settings.json" : `settings-${h}.json`;
      store = new JsonStore<ModelSettings>(join(userDataDir, file), {
        fallback: () => normalizeSettings(null, DEFAULTS[h]),
        parse: (raw) => normalizeSettings(raw, DEFAULTS[h]),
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
  const seed: Harness = isHarness(env) ? env : "claude";
  const defaultHarnessStore = new JsonStore<{ default: Harness }>(join(userDataDir, "harness.json"), {
    fallback: () => ({ default: seed }),
    parse: (raw) => {
      const d = raw && typeof raw === "object" ? (raw as { default?: unknown }).default : undefined;
      return { default: isHarness(d) ? d : seed };
    },
    onCorrupt: (e) => console.warn("[main] failed to read harness.json:", e),
    indent: 2,
  });

  ipcMain.handle("harness:getDefault", async (): Promise<Harness> => {
    return (await defaultHarnessStore.read()).default;
  });

  ipcMain.handle("harness:setDefault", async (_e, harness: unknown): Promise<void> => {
    if (!isHarness(harness)) throw new Error("harness:setDefault requires claude|codex|antigravity|pi");
    await defaultHarnessStore.write({ default: harness });
  });

  ipcMain.handle("models:catalog", async (_e, force: unknown, harness: unknown) => {
    const h = harnessArg(harness);
    if (h === "claude") return claudeCatalog(force === true);
    if (h === "codex") return codexCatalog(force === true);
    if (h === "antigravity") return antigravityCatalog(force === true);
    return piCatalog(force === true);
  });

  registerClaudeIpc();
  registerCodexIpc();
  registerAntigravityIpc();
}

export function stopAllHarnessSessions(): void {
  stopAllClaudeSessions();
  stopAllCodexSessions();
  stopAllAntigravitySessions();
}

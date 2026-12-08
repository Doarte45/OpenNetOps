// One-shot Antigravity completions (chat titles, summaries) on a throwaway
// session of the shared agy process.

import { strAt, type Params } from "../src/lib/wire";
import type { CliCompleteRequest, CliCompletion } from "../src/types/api";
import { levelFor, loadCatalog, type AgyCatalog, type AgyFamily, type NewSessionResult } from "./antigravityCatalog";
import { agyCli } from "./antigravityCli";
import { oneShot, taskPrompt } from "./cliComplete";
import { paths } from "./antigravityProfile";
import { currentServer, getServer, withTimeout } from "./antigravityServer";

/** Text collectors for one-shot completions, by agy session id. */
export const completions = new Map<string, (update: Params) => void>();

/** Cheapest family for titles: a Flash model when there is one. */
function completionFamily(c: AgyCatalog): AgyFamily | null {
  return c.families.find((f) => /flash/i.test(f.id)) ?? c.families.find((f) => f.id === c.defaultFamily) ?? c.families[0] ?? null;
}

export function complete(req: CliCompleteRequest): Promise<CliCompletion | null> {
  return oneShot<string>({
    tag: "antigravity",
    cli: agyCli,
    async run(opened) {
      const s = await getServer();
      const catalog = await loadCatalog(false);
      const family = completionFamily(catalog);
      if (!family) return null;
      const r = await s.request<NewSessionResult>("session/new", {
        cwd: paths().workspace,
        mcpServers: [],
        _meta: { antigravity: { systemPrompt: { append: req.system } } },
      });
      const id = r.sessionId;
      opened(id);
      let text = "";
      completions.set(id, (u) => {
        if (u.sessionUpdate === "agent_message_chunk" && strAt(u, "content", "type") === "text") {
          text += strAt(u, "content", "text") ?? "";
        }
      });
      await s.request("session/set_config_option", { sessionId: id, configId: "model", value: family.id });
      const level = levelFor("low", family.levels);
      if (level) await s.request("session/set_config_option", { sessionId: id, configId: "thought_level", value: level });
      const result = await withTimeout(
        s.request<{ stopReason?: string; usage?: { inputTokens?: number; outputTokens?: number } }>("session/prompt", {
          sessionId: id,
          prompt: [{ type: "text", text: taskPrompt(req) }],
        }),
        60_000,
        "timed out",
      );
      if (result?.stopReason !== "end_turn" || !text.trim()) return null;
      return {
        text: text.trim(),
        usage: { input: result.usage?.inputTokens ?? 0, output: result.usage?.outputTokens ?? 0, cost: 0 },
      };
    },
    onError(sessionId) {
      currentServer()?.notify("session/cancel", { sessionId });
    },
    cleanup(sessionId) {
      completions.delete(sessionId);
      void currentServer()?.request("session/close", { sessionId }).catch(() => {});
    },
  });
}

// One-shot Codex completions (chat titles, summaries) on an ephemeral
// thread of the shared app-server.

import { numAt, strAt, type Params } from "../src/lib/wire";
import { CODEX_DEFAULT_MODEL_ID, resolveModel } from "./codexCatalog";
import { codexCliStatus } from "./codexCli";
import { workspaceDir } from "./codexIsolation";
import { currentServer, getServer } from "./codexServer";

/** Text collectors for one-shot completions, by thread. */
export const completions = new Map<string, (method: string, params: Params) => void>();

export interface CompleteRequest {
  system: string;
  user: string;
}

export async function complete(
  req: CompleteRequest,
): Promise<{ text: string; usage: { input: number; output: number; cost: number } } | null> {
  const status = await codexCliStatus();
  if (status.state !== "ok") return null;
  let threadId: string | null = null;
  try {
    const s = await getServer();
    const model = await resolveModel(CODEX_DEFAULT_MODEL_ID);
    const started = await s.request<{ thread: { id: string } }>("thread/start", {
      model,
      cwd: workspaceDir(),
      approvalPolicy: "never",
      sandbox: "read-only",
      baseInstructions: req.system,
      serviceName: "opennetops",
      ephemeral: true,
    });
    const id = started.thread.id;
    threadId = id;
    const done = new Promise<{ text: string; input: number; output: number } | null>((resolve) => {
      let text = "";
      let input = 0;
      let output = 0;
      completions.set(id, (method, params) => {
        if (method === "item/completed" && strAt(params, "item", "type") === "agentMessage") {
          text = strAt(params, "item", "text") ?? text;
        } else if (method === "thread/tokenUsage/updated") {
          input = numAt(params, "tokenUsage", "total", "inputTokens") ?? input;
          output = numAt(params, "tokenUsage", "total", "outputTokens") ?? output;
        } else if (method === "turn/completed") {
          const ok = strAt(params, "turn", "status") === "completed" && text.trim();
          resolve(ok ? { text: text.trim(), input, output } : null);
        }
      });
    });
    // Codex tends to answer the text as a chat message rather than follow
    // base instructions alone, so the task goes in the message as well.
    const text = `${req.system}\n\n<input>\n${req.user}\n</input>`;
    await s.request("turn/start", {
      threadId: id,
      input: [{ type: "text", text, text_elements: [] }],
      model,
      effort: "low",
    });
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 60_000));
    const result = await Promise.race([done, timeout]);
    if (!result) return null;
    return { text: result.text, usage: { input: result.input, output: result.output, cost: 0 } };
  } catch (e) {
    console.warn("[codex] complete failed:", e);
    return null;
  } finally {
    if (threadId) {
      completions.delete(threadId);
      void currentServer()?.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
  }
}

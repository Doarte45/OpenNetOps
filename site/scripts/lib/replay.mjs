// A scripted agent, so screenshots come out the same on every run and need no
// API key. The renderer's requests to the sidecar's /v1/chat/completions proxy
// are paused over CDP and answered with OpenAI-style SSE from the web demo's
// Scenarios; everything else (tool calls, the Simulator, the Approval gate,
// the audit record) is the real app.

// The turns are the web demo's (app/demo/scenarios.ts), so the site's
// screenshots and its live demo tell the same story. Node runs the .ts file
// directly (type stripping).
import { FIX, reply, SCENARIOS } from "../../../app/demo/scenarios.ts";

/** The prompt the screenshots ask: the fix Scenario's. */
export const PROMPT = FIX.prompt;
export { SCENARIOS };

function chunk(delta, finish = null) {
  const body = { id: "replay", object: "chat.completion.chunk", created: 0, model: "replay", choices: [{ index: 0, delta, finish_reason: finish }] };
  return `data: ${JSON.stringify(body)}\n\n`;
}

function sse({ text, call }, turn) {
  let out = chunk({ role: "assistant", content: text });
  if (call) {
    const fn = { name: call.name, arguments: JSON.stringify(call.args) };
    out += chunk({ tool_calls: [{ index: 0, id: `call_${turn}`, type: "function", function: fn }] });
  }
  return out + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n";
}

/** Answer every chat completion the page sends from the Scenario its latest
 *  message asks for. Each run starts on the original example, so the fix
 *  is never already in place. */
export async function installReplay(cdp) {
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/v1/chat/completions*", requestStage: "Request" }] });
  cdp.on("Fetch.requestPaused", async ({ requestId, request }) => {
    const body = JSON.parse(request.postData ?? "{}");
    const turn = (body.messages ?? []).length;
    await cdp.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "content-type", value: "text/event-stream" }],
      body: Buffer.from(sse(reply(body, false), turn)).toString("base64"),
    });
  });
}

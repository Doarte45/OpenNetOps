// The demo's stand-in for the local sidecar: a fetch() in front of its port
// that answers the few routes the scripted Scenarios use. The agent's turns
// come from scenarios.ts, device output from devices.json (recorded from the
// real Simulator by site/scripts/record-demo-devices.mjs).
//
// The canvas can't change the example's Devices or Links (lock.ts), so the
// one state that matters is whether the fix Scenario has run, which lasts
// until the visitor presses Reset demo: the same ping is answered with the
// failing recording before it and the succeeding one after.
import { SUMMARY_SYSTEM_PROMPT } from "../src/stateCheck/digest";
import { reply, STATE_SUMMARY, type ChatBody, type Turn } from "./scenarios";
import recorded from "./devices.json";

export const DEMO_PORT = 1;
const ORIGIN = `http://127.0.0.1:${DEMO_PORT}`;

export interface Recording {
  path: string;
  request: unknown;
  /** Recorded after the fix Scenario's commit. */
  fixed: boolean;
  response: unknown;
}
const recordings = recorded as Recording[];

type Batch = { device: string; mode: string; commands: string[] };

/** Whether the fix Scenario's commit has run. Set when its config Batch is
 *  answered, as the recorder marks it, rather than read from the Topology the
 *  app sends (debounced, so a request right after the commit could miss it).
 *  Reset demo reloads the page, which clears it. */
let fixed = false;

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** OpenAI-style SSE: the text word by word, then the tool call. */
function completion(turn: Turn, n: number): Response {
  const enc = new TextEncoder();
  const chunk = (delta: unknown, finish: string | null = null) =>
    enc.encode(
      `data: ${JSON.stringify({ id: "demo", object: "chat.completion.chunk", created: 0, model: "demo", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
    );
  // Stop cancels the stream; stop enqueuing then (enqueue would throw).
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      await sleep(500);
      if (cancelled) return;
      c.enqueue(chunk({ role: "assistant", content: "" }));
      for (const word of turn.text.split(/(?<= )/)) {
        if (cancelled) return;
        c.enqueue(chunk({ content: word }));
        await sleep(24);
      }
      if (cancelled) return;
      if (turn.call) {
        const fn = { name: turn.call.name, arguments: JSON.stringify(turn.call.args) };
        c.enqueue(chunk({ tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: fn }] }));
      }
      c.enqueue(chunk({}, turn.call ? "tool_calls" : "stop"));
      c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const OFF_SCRIPT = "(This command isn't part of the demo. Download OpenNetOps to run it on the Simulator.)";

/** A command the demo can't answer: say why instead of failing. */
function offScript(batches: Batch[]) {
  return batches.map((b) => ({
    device: b.device,
    mode: b.mode,
    ok: true,
    error: null,
    results: b.commands.map((command) => ({ command, output: OFF_SCRIPT, truncated: false, duration_ms: 0, sim_path: null })),
  }));
}

async function answer(path: string, body: unknown): Promise<Response> {
  switch (path) {
    case "/healthz":
      return json({ ok: true });
    case "/vendors":
      return json({ vendors: ["vyos", "vpcs", "cisco_ios", "arista_eos", "mikrotik_routeros", "juniper_junos", "linux"] });
    case "/topology": {
      const doc = (body as { document?: { topology?: { nodes?: unknown[] } } }).document;
      return json({ devices_indexed: doc?.topology?.nodes?.length ?? 0, warnings: [] });
    }
    case "/creds":
      return json({ refs: [] });
    case "/v1/chat/completions": {
      const chat = body as ChatBody & { stream?: boolean };
      if (chat.stream) return completion(reply(chat, fixed), chat.messages?.length ?? 0);
      // One-shot side calls (sidecarComplete): the State panel's summary,
      // or a Thread's title.
      const system = chat.messages?.find((m) => m.role === "system")?.content;
      const text = system === SUMMARY_SYSTEM_PROMPT ? STATE_SUMMARY : reply({ messages: chat.messages }, false).text;
      await sleep(600);
      return json({ choices: [{ message: { role: "assistant", content: text } }], usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 } });
    }
    case "/execute":
    case "/execute/stream": {
      const batches = (body as { batches: Batch[] }).batches;
      const key = JSON.stringify(body);
      const hit = recordings.find((r) => r.path === path && r.fixed === fixed && JSON.stringify(r.request) === key);
      if (hit && batches.some((b) => b.mode === "config")) fixed = true;
      await sleep(700);
      if (path === "/execute") return json(hit ? hit.response : { batches: offScript(batches) });
      const lines = hit
        ? String(hit.response)
        : offScript(batches).map((batch, index) => JSON.stringify({ index, batch }) + "\n").join("") + '{"done":true}\n';
      return new Response(lines, { headers: { "content-type": "application/x-ndjson" } });
    }
    default:
      console.warn("[demo] no answer for", path);
      return json({ detail: "Not available in the demo" });
  }
}

export function installFakeSidecar(): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(ORIGIN)) return realFetch(input, init);
    const path = new URL(url).pathname;
    const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
    const body = typeof raw === "string" && raw ? (JSON.parse(raw) as unknown) : undefined;
    return answer(path, body);
  };
}

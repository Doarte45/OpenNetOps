// A scripted agent, so screenshots come out the same on every run and need no
// API key. The renderer's requests to the sidecar's /v1/chat/completions proxy
// are paused over CDP and answered with OpenAI-style SSE built from SCRIPT;
// everything else (tool calls, the Simulator, the Approval gate, the audit
// record) is the real app.

/** The agent's turns for the sample Topology's fault (samples/README.md):
 *  Branch2 has no route back to the HQ LAN, so PC1 can't reach PC4. Turn n
 *  answers the request that already holds n assistant messages. */
export const PROMPT = "Can PC1 reach PC4? If not, find out why and fix it.";

const SCRIPT = [
  {
    text: "I'll start with a ping from PC1 to PC4.",
    calls: [{ device: "PC1", mode: "show", commands: ["ping 10.3.0.10"] }],
  },
  {
    text: "PC1 can't reach PC4. HQ has a route to 10.3.0.0/24, so I'll check both routing tables for the return path.",
    calls: [
      { device: "HQ", mode: "show", commands: ["show ip route"] },
      { device: "Branch2", mode: "show", commands: ["show ip route"] },
    ],
  },
  {
    text:
      "Found it: **Branch2** has no route back to the HQ LAN (10.1.0.0/24), so replies to PC1 are dropped. " +
      "Branch1 uses a default route via HQ; I'll give Branch2 the same one.",
    calls: [
      {
        device: "Branch2",
        mode: "config",
        commands: ["set protocols static route 0.0.0.0/0 next-hop 10.0.13.1", "commit"],
      },
    ],
  },
  {
    text: "Committed. Checking again from PC1:",
    calls: [{ device: "PC1", mode: "show", commands: ["ping 10.3.0.10"] }],
  },
  {
    text:
      "**Fixed.** PC1 now reaches PC4.\n\n" +
      "- **Cause:** Branch2 had no route back to 10.1.0.0/24, so return traffic to the HQ LAN was dropped.\n" +
      "- **Change:** a default route on Branch2 via HQ (`10.0.13.1`), matching Branch1.\n" +
      "- **Check:** ping PC1 → PC4 succeeds.",
  },
];

const TITLE = "PC1 to PC4 reachability";

function chunk(delta, finish = null) {
  const body = { id: "replay", object: "chat.completion.chunk", created: 0, model: "replay", choices: [{ index: 0, delta, finish_reason: finish }] };
  return `data: ${JSON.stringify(body)}\n\n`;
}


function sse({ text, calls = [] }, turn) {
  let out = chunk({ role: "assistant", content: text });
  calls.length &&
    (out += chunk({
      tool_calls: [
        {
          index: 0,
          id: `call_${turn}`,
          type: "function",
          function: { name: "run_commands", arguments: JSON.stringify({ batches: calls }) },
        },
      ],
    }));
  return out + chunk({}, calls.length ? "tool_calls" : "stop") + "data: [DONE]\n\n";
}

/** Answer every chat completion the page sends from SCRIPT. */
export async function installReplay(cdp) {
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/v1/chat/completions*", requestStage: "Request" }] });
  cdp.on("Fetch.requestPaused", async ({ requestId, request }) => {
    const body = JSON.parse(request.postData ?? "{}");
    const turn = (body.messages ?? []).filter((m) => m.role === "assistant").length;
    // Requests without tools are side calls, such as naming the Thread.
    const reply = !body.tools?.length ? { text: TITLE } : (SCRIPT[turn] ?? { text: "Done." });
    await cdp.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "content-type", value: "text/event-stream" }],
      body: Buffer.from(sse(reply, turn)).toString("base64"),
    });
  });
}

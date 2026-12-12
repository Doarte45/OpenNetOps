// The web demo's scripted agent: one Scenario per suggestion an empty Thread
// offers (src/agent/suggestions.ts), all on the example Topology
// (samples/Setup.onops), whose one fault is that Branch2 has no route back to
// the HQ LAN. The site's screenshot and recording scripts replay the same
// turns (site/scripts/lib/replay.mjs), so this file has no imports: Node runs
// it directly.

export interface Batch {
  device: string;
  mode: "show" | "config";
  commands: string[];
}
export interface ToolCall {
  name: "run_commands" | "list_devices";
  args: Record<string, unknown>;
}
/** One assistant turn: its text, then at most one tool call. */
export interface Turn {
  text: string;
  call?: ToolCall;
}
export interface Scenario {
  /** The suggestion that starts it, word for word. */
  prompt: string;
  /** The Thread's title. */
  title: string;
  /** Whether the visitor's own wording asks for it (lower case, words only). */
  matches(words: string): boolean;
  turns: Turn[];
}

const run = (...batches: Batch[]): ToolCall => ({ name: "run_commands", args: { batches } });
const show = (device: string, ...commands: string[]): Batch => ({ device, mode: "show", commands });
const has = (words: string, ...parts: string[]) => parts.every((p) => new RegExp(`\\b${p}`).test(words));

const devices: Scenario = {
  prompt: "What devices do I have?",
  title: "Devices in the example",
  matches: (w) => has(w, "devices?\\b") || has(w, "inventory"),
  turns: [
    { text: "I'll read the Topology.", call: { name: "list_devices", args: {} } },
    {
      text:
        "The example is a three-site network, all **Simulated devices**:\n\n" +
        "- **Routers (VyOS):** HQ, Branch1 and Branch2. HQ links to each branch over a /30.\n" +
        "- **HQ LAN (10.1.0.0/24):** PC1 and PC2, behind Switch1, an unmanaged switch.\n" +
        "- **Branch1 LAN (10.2.0.0/24):** PC3.\n" +
        "- **Branch2 LAN (10.3.0.0/24):** PC4.\n\n" +
        "The Simulator answers their commands, so no credentials or lab are needed. " +
        "Try *Show the routing table on every router* next.",
    },
  ],
};

const routes: Scenario = {
  prompt: "Show the routing table on every router",
  title: "Routing tables",
  matches: (w) => has(w, "rout"),
  turns: [
    {
      text: "Running `show ip route` on HQ, Branch1 and Branch2.",
      call: run(show("HQ", "show ip route"), show("Branch1", "show ip route"), show("Branch2", "show ip route")),
    },
    {
      text:
        "- **HQ** has its connected networks plus static routes to both branch LANs: 10.2.0.0/24 via Branch1 and 10.3.0.0/24 via Branch2.\n" +
        "- **Branch1** has its connected networks and a default route via HQ (10.0.12.1).\n" +
        "- **Branch2** has only its connected networks: **no default route and no route to 10.1.0.0/24**.\n\n" +
        "So traffic can reach Branch2's LAN, but Branch2 has no way to send replies back. " +
        "*Check reachability between all sites* will show the effect.",
    },
  ],
};

const reachability: Scenario = {
  prompt: "Check reachability between all sites",
  title: "Reachability between sites",
  matches: (w) => has(w, "reach") || has(w, "ping") || has(w, "connectivity"),
  turns: [
    {
      text: "I'll ping between the site LANs: HQ to Branch1, HQ to Branch2 and Branch1 to Branch2.",
      call: run(show("PC1", "ping 10.2.0.10"), show("PC1", "ping 10.3.0.10"), show("PC3", "ping 10.3.0.10")),
    },
    {
      text:
        "| From | To | Result |\n|---|---|---|\n" +
        "| PC1 (HQ) | PC3 (Branch1) | reachable |\n" +
        "| PC1 (HQ) | PC4 (Branch2) | **times out** |\n" +
        "| PC3 (Branch1) | PC4 (Branch2) | **times out** |\n\n" +
        "Everything to **Branch2's LAN** fails. Both paths reach Branch2 through HQ, so the likely cause is Branch2 " +
        "having no route back. Ask *Can PC1 reach PC4? If not, find out why and fix it.* to diagnose and fix it.",
    },
  ],
};

const fix: Scenario = {
  prompt: "Can PC1 reach PC4? If not, find out why and fix it.",
  title: "PC1 to PC4 reachability",
  // Names PC1 and PC4, whatever the wording: checked before `reachability`.
  matches: (w) => has(w, "pc1\\b") && has(w, "pc4\\b"),
  turns: [
    { text: "I'll start with a ping from PC1 to PC4.", call: run(show("PC1", "ping 10.3.0.10")) },
    {
      text: "PC1 can't reach PC4. HQ has a route to 10.3.0.0/24, so I'll check both routing tables for the return path.",
      call: run(show("HQ", "show ip route"), show("Branch2", "show ip route")),
    },
    {
      text:
        "Found it: **Branch2** has no route back to the HQ LAN (10.1.0.0/24), so replies to PC1 are dropped. " +
        "Branch1 uses a default route via HQ; I'll give Branch2 the same one.",
      call: run({
        device: "Branch2",
        mode: "config",
        commands: ["set protocols static route 0.0.0.0/0 next-hop 10.0.13.1", "commit"],
      }),
    },
    { text: "Committed. Checking again from PC1:", call: run(show("PC1", "ping 10.3.0.10")) },
    {
      text:
        "**Fixed.** PC1 now reaches PC4.\n\n" +
        "- **Cause:** Branch2 had no route back to 10.1.0.0/24, so return traffic to the HQ LAN was dropped.\n" +
        "- **Change:** a default route on Branch2 via HQ (`10.0.13.1`), matching Branch1.\n" +
        "- **Check:** ping PC1 → PC4 succeeds.",
    },
  ],
};

/** The State panel's summary of the example's state check. The check reads
 *  interfaces, addressing and OSPF, which the fix doesn't touch, so it is the
 *  same before and after it: the missing route is for the agent to find. */
export const STATE_SUMMARY =
  "Nothing is wrong in what this check covers: every Link between HQ, Branch1 and Branch2 is up, with matching " +
  "subnets and MTUs on both ends. None of the routers runs OSPF, so there are no adjacencies or areas to check; " +
  "they route with static routes, which **this check doesn't test end to end**. Ask the agent to check " +
  "reachability between the sites for that.";

/** In the suggestions' order. */
export const SCENARIOS: Scenario[] = [devices, routes, reachability, fix];

/** The Scenario a message asks for, if any. Exact prompts first, then the
 *  most specific wording: PC1 and PC4 before "reach". */
export function scenarioFor(text: string): Scenario | undefined {
  const exact = SCENARIOS.find((s) => s.prompt === text.trim());
  if (exact) return exact;
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return [fix, routes, reachability, devices].find((s) => s.matches(words));
}

/** The Scenario that changes the network: it ends with Branch2 fixed. */
export const FIX = fix;
/** Branch2's line the fix adds, to tell a fixed Topology from the example. */
export const FIX_LINE = "set protocols static route 0.0.0.0/0 next-hop 10.0.13.1";

/** Every batch list the Scenarios run, in order: what the recorder must
 *  capture and the fake sidecar answers. */
export function scriptedRuns(s: Scenario): Batch[][] {
  return s.turns.flatMap((t) => (t.call?.name === "run_commands" ? [t.call.args.batches as Batch[]] : []));
}

/** The href prefix of a prompt link: the demo page fills the composer with
 *  the prompt when one is clicked (main.ts). A fragment, since the chat's
 *  Markdown drops unknown URL schemes. */
export const PROMPT_LINK = "#demo=";

/** The menu shown for anything off-script, each prompt a link. */
export function menu(intro: string): string {
  return `${intro}\n\n${SCENARIOS.map((s) => `- [${s.prompt}](${PROMPT_LINK}${encodeURIComponent(s.prompt)})`).join("\n")}`;
}

export interface ChatBody {
  tools?: unknown[];
  messages?: Array<{ role: string; content: unknown }>;
}
const textOf = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p: { text?: string }) => p.text ?? "").join("")
      : "";

const RESET = "Press **Reset demo** at the top of the page to start again from the original example";
const DOWNLOAD = "or download OpenNetOps to try it on your own network.";

/** The reply to the visitor's latest message: the Scenario it asks for, at
 *  the turn its assistant messages so far have reached. */
export function reply(body: ChatBody, fixed: boolean): Turn {
  const messages = body.messages ?? [];
  // Requests without tools are side calls, such as naming the Thread: its
  // transcript holds the prompt word for word when a suggestion started it.
  if (!body.tools?.length) {
    const texts = messages.map((m) => textOf(m.content));
    return { text: SCENARIOS.find((s) => texts.some((t) => t.includes(s.prompt)))?.title ?? "OpenNetOps demo" };
  }
  let last = -1;
  messages.forEach((m, i) => {
    if (m.role === "user") last = i;
  });
  const turn = messages.slice(last + 1).filter((m) => m.role === "assistant").length;
  const scenario = last < 0 ? undefined : scenarioFor(textOf(messages[last].content));
  if (!scenario) return { text: menu("This demo's agent is scripted, and it knows these conversations. Pick one:") };
  // The demo's device output is for the original example; reading the
  // Topology works either way.
  if (turn === 0 && fixed && scriptedRuns(scenario).length > 0) {
    return {
      text:
        scenario === FIX
          ? `That's fixed: Branch2 has its route, so PC1 reaches PC4. ${RESET} and run it again, ${DOWNLOAD}`
          : `Branch2 has been fixed, and this demo's answers are for the original example. ${RESET}, ${DOWNLOAD}`,
    };
  }
  return scenario.turns[turn] ?? { text: `That's the end of this conversation. Pick another suggestion in a new thread, ${DOWNLOAD}` };
}

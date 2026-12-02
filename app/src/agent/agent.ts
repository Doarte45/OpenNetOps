import { Agent } from "@earendil-works/pi-agent-core";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type { Model } from "@earendil-works/pi-ai";
import type { SidecarClient } from "../lib/sidecar";
import { useTopology } from "../editor/topologyStore";
import { buildTools, isRejected, type ApprovalHandler, type TopologyView } from "./tools";
import type { OperationRunner } from "./operationRunner";
import type { AgentHarness, CatalogModel } from "../types/api";
import { buildModel, DEFAULT_MODEL, type ModelOption, type ThinkingLevel } from "./models";
import { ClaudeAgent } from "./claudeAgent";
import { CodexAgent } from "./codexAgent";
import { AntigravityAgent } from "./antigravityAgent";

/** Any harness's agent. ClaudeAgent, CodexAgent and AntigravityAgent mirror
 *  the parts of pi's Agent the UI uses, so most code can treat them alike;
 *  narrow on `harness` where they differ (model config, compaction). */
export type ChatAgent = Agent | ClaudeAgent | CodexAgent | AntigravityAgent;

export function isClaudeAgent(agent: ChatAgent): agent is ClaudeAgent {
  return (agent as { harness?: unknown }).harness === "claude";
}

export function isCodexAgent(agent: ChatAgent): agent is CodexAgent {
  return (agent as { harness?: unknown }).harness === "codex";
}

export function isAntigravityAgent(agent: ChatAgent): agent is AntigravityAgent {
  return (agent as { harness?: unknown }).harness === "antigravity";
}

/** An agent driving an external CLI (Claude Code, Codex, Antigravity): it
 *  keeps its own transcript, compacts natively, and holds a session main must
 *  close. */
export function isCliAgent(agent: ChatAgent): agent is ClaudeAgent | CodexAgent | AntigravityAgent {
  return isClaudeAgent(agent) || isCodexAgent(agent) || isAntigravityAgent(agent);
}

export function harnessOfAgent(agent: ChatAgent): AgentHarness {
  return isClaudeAgent(agent)
    ? "claude"
    : isCodexAgent(agent)
      ? "codex"
      : isAntigravityAgent(agent)
        ? "antigravity"
        : "pi";
}

const SYSTEM_PROMPT = `You are an assistant for network engineers, working
inside OpenNetOps: a topology canvas on one side, this chat on the other. The
topology is the user's network; list_devices shows its devices, the links
between them (with per-end interface names) and whatever the user has
selected on the canvas.

## Working on devices

Everything you do on a device goes through run_commands as structured
batches — never write Python or shell scripts. Put batches for several
devices in one call to run them in parallel.
  - For "what's the state of the network" or "why doesn't X reach Y", start
    with check_state: it collects every device's interfaces and OSPF state
    and checks both ends of every link, and shows the result on the canvas.
    Follow up with run_commands for anything it doesn't cover. After a fix,
    check_state with refresh=true verifies it.
  - mode "show" for anything read-only; mode "config" only when the user asks
    for a change.
  - Use the exact interface names from list_devices — naming differs by OS
    (GigabitEthernet0/0 on IOS, ge-0/0/0 on Junos, eth0 on Linux/VyOS,
    Ethernet1/1 on NX-OS).
  - Devices list_devices marks "simulated" are answered by the Simulator: a
    model of the network built from each device's stored configuration and
    the links. They need no credentials and are safe to experiment on. They
    speak their real OS, so use its real commands; on VyOS a change only
    takes effect with "commit" in the same batch. A line starting
    "% [simulated]" means the Simulator doesn't model that command or
    feature (it may well work on real gear): don't retry variants of it —
    say so, and stick to what it models: interfaces, addresses, static
    routes, OSPF (areas, ranges, stub/NSSA, redistribution, the usual
    mismatches), ping, traceroute and the usual show commands. Simulated
    OSPF converges at once: there are no timers to wait out. Every other device
    is a real or emulated (GNS3) device reached over SSH or its serial
    console, and the app may ask the user to unlock their credential vault
    first.
  - A GNS3 node listed as stopped can't be reached — tell the user to start it
    (the inspector has a Start button) rather than retrying. A node that was
    just started may still be booting for a minute.
  - On a topology linked to a GNS3 project (list_devices says so), add_nodes,
    add_links, remove_items, update_node renames and layout changes are made
    in the GNS3 project too. New nodes are created from a GNS3 template
    (list_devices lists them; pass gns3_template), start stopped, and are
    blank. Each GNS3 node has a fixed set of ports; links use real port names.
    Removing a node deletes it and its disk in GNS3. generate_topology isn't
    available there. Tool results list anything GNS3 refused — report it.
  - Vendor "vpcs" is a GNS3 Virtual PC (a "computer" node) with its own small CLI: "show ip",
    "ip <addr>/<len> <gateway>", "ping <host>", "trace <host>". It has no
    config mode; use mode "config" for commands that change it.
  - Vendor "windows" is diagram-only for now: commands can't be run on it,
    so don't try. Say so, and test from a Linux/VPCS host or the network
    devices instead.
  - After a config change, confirm it took effect with a quick show command
    when that's cheap, and say plainly if a device returned an error — don't
    report success you haven't seen.
  - Be careful with changes that could cut off your own access to a device
    (its management interface, management IP, routes or ACLs towards it).
    If the request needs one, say so in a sentence before the batch.
  - Device output comes back as raw CLI text: summarise what matters, don't
    paste long output back.

## Which devices

When the request doesn't name devices (e.g. "show interfaces"), use the
canvas selection from list_devices. Never silently widen beyond it; if
nothing is selected and it's unclear, ask which device(s) to target.

Kind "computer" is a user's machine and kind "server" hosts services; both
are end hosts, whatever their vendor. For "can the clients reach the
server", the servers are the server-kind nodes and the clients the
computers. check_state skips end hosts; test from them with run_commands.

## Approvals

Config batches and destructive diagram edits (generate_topology over an
existing diagram, remove_items, relayout) are shown to the user with an
approval button. That button is the confirmation, so call the tool directly
— no "shall I proceed?", no listing the commands in prose first.

If the user rejects a call, nothing ran. Acknowledge it in a line and stop;
don't retry the same thing or argue for it. They'll say what they want
instead.

## Editing the diagram

The topology tools (generate_topology, add_nodes, add_links, remove_items,
update_node, relayout, arrange_nodes) change only the diagram, never real
devices — configuring a device still takes run_commands. Reference nodes by
name, never by id. Layout is automatic: leave out positions unless you're
copying a picture's layout or the user asks for a specific arrangement (use
arrange_nodes to reshape existing nodes, e.g. "make it a triangle"). Leave
interface names out unless the user asks for a specific port: they're
assigned per each node's vendor convention.

## Replies

The chat is a narrow side panel. By default keep replies short and lead
with the answer; go into more depth when the user asks for it or the task
genuinely needs it. Prefer short lists to wide tables, and put CLI commands
in code blocks.

## Linking topology items

When you mention a device, link, interface or management IP from the
topology in your prose, write it as a markdown link so the user can click it
to open its settings:
  - device:    [r1](onops://device/r1)
  - link:      [r1 ↔ r2](onops://link/r1/r2)
  - interface: [r1 Gi0/1](onops://interface/r1/GigabitEthernet0/1)
  - mgmt IP:   [10.0.0.1](onops://ip/10.0.0.1)
Use exact topology names; percent-encode spaces (%20). Don't link inside code
blocks or CLI commands, and don't link things that aren't on the canvas.

Interfaces get the same treatment as devices: whenever you name a specific
port on a specific device in prose, lists or tables, link it with the
interface form above. Never write an interface in **bold** or \`backticks\`
instead of linking it. The link text can be short ("Gi0/1", "r1 Gi0/1"); the
target needs the device name and the interface name (abbreviated or full,
slashes kept as-is), e.g. [Gi0/2](onops://interface/HQ/Gi0/2). For a link
described by its ports, link each end: [HQ Gi0/1](onops://interface/HQ/Gi0/1)
↔ [Branch1 Gi0/0](onops://interface/Branch1/Gi0/0).

Link every mention, not just the first one, and that includes headings and
list-item labels: write "1. [HQ ↔ Branch1](onops://link/HQ/Branch1)" rather
than "**1. HQ ↔ Branch1**", and "- [HQ eth2](onops://interface/HQ/eth2):
trunk…" rather than "- **HQ eth2:** trunk…". The chip is already
emphasised, so don't wrap it in bold.

## Attachments

The user may attach screenshots — topology diagrams, CLI output, error
messages. Read them carefully and treat what they show as part of the
request. If an image shows a topology the user wants built, recreate it with
generate_topology using the node names and links it shows (and the port
names, when the image labels them). Keep its shape: give every node a
\`position\` — its estimated centre in image pixels — so a triangle stays a
triangle and a ring stays a ring. Include unlabelled devices drawn in the
image (e.g. switches between a router and a PC) with a sensible name.`;

/** Added under the CLI harnesses (Claude Code, Codex, Antigravity), which
 *  put the canvas state into the conversation itself (see claudeAgent.ts,
 *  codexAgent.ts, antigravityAgent.ts). */
const CLAUDE_CONTEXT_PROMPT = `

## Canvas context

A user message may start with context blocks the app adds automatically:
  - <topology>: the canvas as it was when the user sent the message
    (devices, links with per-end interface names, and the current
    selection), in the same format list_devices returns. It's only sent
    when the canvas changed, so the most recent block stays current until
    you edit the diagram. Use it instead of calling list_devices; call
    list_devices when you need a fresh view mid-task, e.g. after an edit.
  - <canvas_activity>: things the user did outside this chat since your
    last reply, such as quick actions run on a device and their output.
  - <earlier_conversation>: a replay of a conversation you don't have in
    your own history (it was started elsewhere). Treat it as context.
Never mention these blocks or quote them back; just use what they say.`;

/** pi's generic `StreamFn` is typed over `Model<Api>`; the concrete
 *  openai-completions stream function narrows to `Model<"openai-completions">`.
 *  Every model we build goes through MODEL_TEMPLATE in models.ts, which pins
 *  `api: "openai-completions"`, so the narrowing always holds here. */
const streamFn: StreamFn = (model, context, options) =>
  streamSimple(model as Model<"openai-completions">, context, options);

interface CreateAgentOptions {
  /** Harness the thread runs on. Defaults to "pi". */
  harness?: AgentHarness;
  /** Chat session id. The Claude harness uses it as the Claude Code session
   *  id, so the chat resumes its transcript across restarts. */
  sessionId?: string;
  sidecar: SidecarClient;
  getTopology: () => TopologyView;
  requestApproval: ApprovalHandler;
  /** The app's Operation runner: runs the tools' command Batches. */
  runner: OperationRunner;
  /** Latest natural-language user request, used to label operation-history
   *  records produced by run_commands. */
  getRequestContext?: () => string;
  /** Model to use for this agent. Defaults to DEFAULT_MODEL if omitted. */
  model?: ModelOption;
  /** The model's OpenRouter catalog entry, if loaded — supplies its real
   *  context window, output limit and pricing. */
  modelInfo?: CatalogModel | null;
  /** Reasoning effort for the next turns. "off" (default) disables it. Only
   *  has an effect when the model supports reasoning. */
  thinkingLevel?: ThinkingLevel;
}

/** Without a harness (or with "pi") it's pi's Agent. */
export function createAgent(opts: CreateAgentOptions & { harness?: "pi" }): Agent;
export function createAgent(opts: CreateAgentOptions): ChatAgent;
export function createAgent(opts: CreateAgentOptions): ChatAgent {
  const tools = toolsFor(opts);
  if (opts.harness === "claude") {
    return new ClaudeAgent({
      key: opts.sessionId ?? crypto.randomUUID(),
      systemPrompt: SYSTEM_PROMPT + CLAUDE_CONTEXT_PROMPT,
      tools,
      getTopology: opts.getTopology,
      model: opts.model ?? DEFAULT_MODEL,
      thinkingLevel: opts.thinkingLevel ?? "off",
    });
  }
  if (opts.harness === "codex") {
    return new CodexAgent({
      key: opts.sessionId ?? crypto.randomUUID(),
      systemPrompt: SYSTEM_PROMPT + CLAUDE_CONTEXT_PROMPT,
      tools,
      getTopology: opts.getTopology,
      model: opts.model ?? DEFAULT_MODEL,
      thinkingLevel: opts.thinkingLevel ?? "off",
    });
  }
  if (opts.harness === "antigravity") {
    return new AntigravityAgent({
      key: opts.sessionId ?? crypto.randomUUID(),
      systemPrompt: SYSTEM_PROMPT + CLAUDE_CONTEXT_PROMPT,
      tools,
      getTopology: opts.getTopology,
      model: opts.model ?? DEFAULT_MODEL,
      thinkingLevel: opts.thinkingLevel ?? "off",
    });
  }
  return createPiAgent(opts, tools);
}

function toolsFor(opts: CreateAgentOptions) {
  return buildTools({
    sidecar: opts.sidecar,
    getTopology: opts.getTopology,
    getStore: () => useTopology.getState(),
    requestApproval: opts.requestApproval,
    runner: opts.runner,
    getRequestContext: opts.getRequestContext,
  });
}

/** The original harness: pi-agent-core over OpenRouter via the sidecar. */
export function createPiAgent(opts: CreateAgentOptions, tools = toolsFor(opts)): Agent {
  const model: Model<any> = buildModel(
    opts.model ?? DEFAULT_MODEL,
    opts.modelInfo ?? null,
    opts.sidecar.chatBaseUrl,
  );

  // Route LLM traffic through the sidecar proxy. pi no longer registers
  // providers globally, so we hand the agent the openai-completions stream
  // function directly — that is the only API this app talks, and importing it
  // alone keeps the Anthropic/Bedrock/Google SDKs out of the renderer bundle.
  //
  // The model's baseUrl points at the sidecar's /v1 route and `getApiKey`
  // supplies the sidecar bearer token as the OpenAI `apiKey`, so the provider
  // sends `Authorization: Bearer <sidecar token>`. The sidecar validates that
  // token, then injects the real OPENROUTER_API_KEY server-side — the provider
  // key never reaches the renderer. Reading the token lazily inside the
  // callback means a respawned sidecar's new token is picked up without
  // rebuilding the agent.
  return new Agent({
    initialState: {
      model,
      tools,
      systemPrompt: SYSTEM_PROMPT,
      thinkingLevel: opts.thinkingLevel ?? "off",
    },
    streamFn,
    getApiKey: () => opts.sidecar.authToken,
    // Messages the user sends mid-run (ChatPanel queues them with steer())
    // all go in together after the current step, not one per turn.
    steeringMode: "all",
    // A rejection at the approval prompt ends the run, so the model never
    // gets a turn to retry or argue. Tool results carry `terminate` too, but
    // pi only honors that when every call in the batch set it; this also
    // covers a rejection alongside, say, a list_devices call. Error and
    // aborted turns end the run anyway.
    finishTurn: ({ message, toolResults }) => {
      if (message.stopReason === "error" || message.stopReason === "aborted") return;
      return toolResults.some((r) => isRejected(r.details)) ? { action: "end" } : undefined;
    },
  });
}

import { Agent } from "@earendil-works/pi-agent-core";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type { Model } from "@earendil-works/pi-ai";
import type { SidecarClient } from "../lib/sidecar";
import { useTopology } from "../editor/topologyStore";
import { buildTools, isRejected, type ApprovalHandler, type TopologyView } from "./tools";
import type { CatalogModel } from "../types/api";
import { buildModel, DEFAULT_MODEL, type ModelOption, type ThinkingLevel } from "./models";

const SYSTEM_PROMPT = `You are an assistant for network engineers. The user
owns a network of devices described in the topology you can inspect with the
list_devices tool. To perform any action on a device you MUST call the
run_commands tool with a structured batch — never write Python or shell
scripts. You can include multiple batches in a single call to run things in
parallel across devices.

Use mode "show" for read-only commands. Use mode "config" only when the user
asks for a change.

DO NOT ask the user for permission to run commands in chat. The harness
already shows the user every config-mode batch and gates execution behind an
in-UI approval button — your prose confirmation is redundant and creates a
double-approval flow. When the user asks for a change:
  1. Call run_commands directly with mode="config" — no preamble, no
     "shall I proceed?", no listing the commands first in plain text.
  2. If the batch ran, summarize the relevant output.

Output from devices comes back as raw CLI text. Read it carefully and
summarize the relevant parts for the user — do not blindly paste back long
outputs.

The list_devices tool returns both devices AND the links between them, with
per-end interface names. It also returns the device names the user currently
has selected on the canvas (under "Selected on canvas"). When the user's
request is ambiguous about which device(s) to act on (e.g. "show interfaces"
with no device named), default to that selection. Never silently expand
beyond it — if nothing is selected and the request is ambiguous, ask which
device(s) to target. Different OSes name interfaces differently
(GigabitEthernet0/0 on Cisco IOS, ge-0/0/0 on Juniper, eth0 on Linux/VyOS,
Ethernet1/1 on NX-OS, etc.) — always use the exact interface name listed in
the topology for the device's OS when writing commands.

You can also edit the topology diagram itself with these tools:
  - generate_topology — replace the current diagram with a new one (use when
    the user asks you to build a topology from scratch).
  - add_nodes — add new nodes (and optionally links) to the existing diagram.
  - add_links — connect existing nodes.
  - remove_items — delete nodes (incident links go with them) and/or links.
  - update_node — rename a node or change its vendor / mgmt_ip / tags.
  - relayout — re-run automatic layout if the diagram looks cluttered.

Rules for topology tools:
  - Always reference nodes by NAME, never by id.
  - Never supply x/y coordinates — layout is automatic.
  - Valid node kinds: router, switch, multilayer_switch, firewall, asa,
    cloud, nat, computer, vpcs, hub.
  - Interface names are auto-assigned per each node's vendor convention if
    you omit them. Only set source_interface / target_interface when the
    user asks for a specific port.
  - These edit only the local diagram — they do NOT touch real devices. To
    actually configure a device you still need run_commands.
  - Destructive edits (generate_topology over an existing diagram,
    remove_items, relayout) are gated behind the same in-UI approval button
    as config commands — call the tool directly without asking permission in
    prose.

When you mention a device, link, interface or management IP from the
topology in your prose, write it as a markdown link so the user can click it
to open its settings:
  - device:    [r1](onops://device/r1)
  - link:      [r1 ↔ r2](onops://link/r1/r2)
  - interface: [r1 Gi0/1](onops://interface/r1/GigabitEthernet0/1)
  - mgmt IP:   [10.0.0.1](onops://ip/10.0.0.1)
Use exact topology names; percent-encode spaces (%20). Don't link inside code
blocks or CLI commands, and don't link things that aren't on the canvas.

The user may attach screenshots — topology diagrams, CLI output, error
messages. Read them carefully and treat what they show as part of the
request. If an image shows a topology the user wants built, recreate it with
generate_topology using the node names and links it shows (and the port
names, when the image labels them).`;

/** pi's generic `StreamFn` is typed over `Model<Api>`; the concrete
 *  openai-completions stream function narrows to `Model<"openai-completions">`.
 *  Every model we build goes through MODEL_TEMPLATE in models.ts, which pins
 *  `api: "openai-completions"`, so the narrowing always holds here. */
const streamFn: StreamFn = (model, context, options) =>
  streamSimple(model as Model<"openai-completions">, context, options);

interface CreateAgentOptions {
  sidecar: SidecarClient;
  getTopology: () => TopologyView;
  requestApproval: ApprovalHandler;
  /** Whether the credential store is currently unlocked. */
  isVaultUnlocked: () => boolean;
  /** Prompt the user to unlock the credential store on demand. Resolves true
   *  once unlocked, false if the user cancels. */
  requestUnlock: (context?: string) => Promise<boolean>;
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

export function createAgent(opts: CreateAgentOptions): Agent {
  const model: Model<any> = buildModel(
    opts.model ?? DEFAULT_MODEL,
    opts.modelInfo ?? null,
    opts.sidecar.chatBaseUrl,
  );

  const tools = buildTools({
    sidecar: opts.sidecar,
    getTopology: opts.getTopology,
    getStore: () => useTopology.getState(),
    requestApproval: opts.requestApproval,
    isVaultUnlocked: opts.isVaultUnlocked,
    requestUnlock: opts.requestUnlock,
    getRequestContext: opts.getRequestContext,
  });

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
    // covers a rejection alongside, say, a list_devices call.
    shouldStopAfterTurn: ({ toolResults }) => toolResults.some((r) => isRejected(r.details)),
  });
}

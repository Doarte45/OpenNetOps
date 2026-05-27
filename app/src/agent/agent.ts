import { Agent } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import type { SidecarClient } from "../lib/sidecar";
import { useTopology } from "../editor/topologyStore";
import { buildTools, type ApprovalHandler, type TopologyView } from "./tools";

const MODEL: Model<any> = {
  id: "openai/gpt-5.4-mini",
  name: "OpenRouter (gpt-5.4-mini)",
  api: "openai-completions",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
  headers: {
    "HTTP-Referer": "https://opennetops.local",
    "X-Title": "OpenNetOps",
  },
};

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
  2. If the run_commands tool result indicates the user rejected the batch,
     acknowledge that briefly and stop. Do not retry or argue.
  3. If the batch ran, summarize the relevant output.

Output from devices comes back as raw CLI text. Read it carefully and
summarize the relevant parts for the user — do not blindly paste back long
outputs.

The list_devices tool returns both devices AND the links between them, with
per-end interface names. Different OSes name interfaces differently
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
    actually configure a device you still need run_commands.`;

interface CreateAgentOptions {
  sidecar: SidecarClient;
  openrouterApiKey: string;
  getTopology: () => TopologyView;
  requestApproval: ApprovalHandler;
}

export function createAgent(opts: CreateAgentOptions): Agent {
  // Pi's openai-completions provider looks up the API key via
  //   getEnvApiKey("openrouter") -> process.env.OPENROUTER_API_KEY
  // with a process.env.OPENAI_API_KEY fallback. In the renderer process.env
  // is a shim; we make sure it exists and inject both names so either lookup
  // path resolves.
  const g = globalThis as unknown as { process: { env: Record<string, string> } };
  if (!g.process) g.process = { env: {} } as any;
  if (!g.process.env) g.process.env = {};
  g.process.env.OPENROUTER_API_KEY = opts.openrouterApiKey;
  g.process.env.OPENAI_API_KEY = opts.openrouterApiKey;

  const tools = buildTools({
    sidecar: opts.sidecar,
    getTopology: opts.getTopology,
    getStore: () => useTopology.getState(),
    requestApproval: opts.requestApproval,
  });

  return new Agent({
    initialState: {
      model: MODEL,
      tools,
      systemPrompt: SYSTEM_PROMPT,
    },
  });
}

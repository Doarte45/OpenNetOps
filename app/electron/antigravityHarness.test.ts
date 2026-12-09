import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const userData = mkdtempSync(join(tmpdir(), "onops-agy-"));
vi.mock("electron", () => ({
  app: { getPath: () => userData, getVersion: () => "0.0.0" },
  BrowserWindow: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: () => {} },
}));

const {
  GATE_SCRIPT,
  browserCommand,
  catalogFromSession,
  cleanArgs,
  configAddsSomething,
  handleMcpMessage,
  hookCommand,
  levelFor,
  neutralizeSlash,
  parseAuthUrl,
  shellQuote,
  toCatalogModel,
} = {
  ...(await import("./antigravityHarness")),
  ...(await import("./antigravityProfile")),
  ...(await import("./antigravityMcp")),
  ...(await import("./antigravityCatalog")),
};
const { parseVersion } = await import("./antigravityCli");

/** session/new as agy 1.5.14 returns it (trimmed). */
const NEW_SESSION = {
  sessionId: "s-1",
  models: {
    availableModels: [
      "gemini-4-neon-high",
      "gemini-4-neon-xhigh",
      "gemini-4-neon-medium",
      "gemini-4-neon-low",
      "gemini-4-argon-medium",
      "gemini-4-argon-high",
      "gemini-4-argon-low",
      "gemini-pro-orchestrator-neon",
      "gemini-3.8-flash-high",
      "gemini-3.8-flash-medium",
      "gemini-3.8-flash-low",
      "claude-sonnet-5-5-low",
      "claude-sonnet-5-5-high",
      "gpt-oss-120b-medium",
    ].map((modelId) => ({ modelId, name: modelId })),
    currentModelId: "gemini-4-neon-high",
  },
  configOptions: [
    {
      id: "model",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-argon", name: "Gemini 4 Argon" },
        { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
        { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
    },
    { id: "thought_level", currentValue: "high", options: [] },
    { id: "mode", currentValue: "default", options: [] },
  ],
};

describe("antigravity catalog", () => {
  const catalog = catalogFromSession(NEW_SESSION);

  it("groups agy's model ids into families with their levels", () => {
    expect(catalog.defaultFamily).toBe("gemini-4-neon");
    expect(catalog.defaultLevel).toBe("high");
    const byId = Object.fromEntries(catalog.families.map((f) => [f.id, f.levels]));
    expect(byId).toEqual({
      "gemini-4-neon": ["low", "medium", "high", "xhigh"],
      "gemini-4-argon": ["low", "medium", "high"],
      "gemini-pro-orchestrator-neon": [],
      "gemini-3.8-flash": ["low", "medium", "high"],
      "claude-sonnet-5-5": ["low", "high"],
      "gpt-oss-120b-medium": [],
    });
  });

  it("maps families onto catalog entries", () => {
    const neon = toCatalogModel(catalog.families[0]!, "high");
    expect(neon).toMatchObject({
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      reasoning: true,
      reasoningEfforts: ["low", "medium", "high", "xhigh"],
      reasoningDefault: "high",
      reasoningMandatory: true,
      vision: true,
      inputPrice: null,
    });
    const oss = toCatalogModel(catalog.families.at(-1)!, "high");
    expect(oss).toMatchObject({ reasoning: false, reasoningEfforts: null, vision: false });
    // A default level the family lacks falls back to its highest.
    const sonnet = catalog.families.find((f) => f.id === "claude-sonnet-5-5")!;
    expect(toCatalogModel(sonnet, "medium").reasoningDefault).toBe("high");
  });

  it("maps thinking levels onto the family's levels", () => {
    expect(levelFor("high", ["low", "medium", "high", "xhigh"])).toBe("high");
    expect(levelFor("max", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(levelFor("xhigh", ["low", "medium", "high"])).toBe("high");
    expect(levelFor("medium", ["low", "high"])).toBe("low");
    expect(levelFor("off", ["low", "high"])).toBe("low");
    expect(levelFor("high", [])).toBeNull();
  });
});

describe("tool gate", () => {
  // A directory name with a space and a quote, to exercise the quoting.
  const dir = join(userData, "it's a dir");
  mkdirSync(dir, { recursive: true });
  const gate = join(dir, "gate.cjs");
  writeFileSync(gate, GATE_SCRIPT);

  /** Run the hook exactly as agy does (sh -c <command>, payload on stdin). */
  function runHook(payload: string): Record<string, unknown> {
    const out = execFileSync("sh", ["-c", hookCommand(process.execPath, gate, "linux")], { input: payload });
    return JSON.parse(out.toString()) as Record<string, unknown>;
  }

  it.skipIf(process.platform === "win32")("allows only OpenNetOps' MCP tools", () => {
    const call = (name: string) => JSON.stringify({ hookEventName: "PreToolUse", toolCall: { id: "c1", name, args: {} } });
    expect(runHook(call("mcp_opennetops_list_devices"))).toEqual({ decision: "allow" });
    for (const name of ["write_file", "run_command", "invoke_subagent", "search_web", "mcp_other_tool", "mcp_opennetops"]) {
      expect(runHook(call(name))).toMatchObject({ decision: "deny" });
    }
  });

  it.skipIf(process.platform === "win32")("denies when the payload can't be read", () => {
    expect(runHook("not json")).toMatchObject({ decision: "deny" });
    expect(runHook("{}")).toMatchObject({ decision: "deny" });
  });

  it("quotes commands for sh and cmd", () => {
    expect(shellQuote("/a/it's", "linux")).toBe(`'/a/it'"'"'s'`);
    expect(hookCommand("/opt/On/electron", "/x/gate.cjs", "linux")).toBe(
      "ELECTRON_RUN_AS_NODE=1 '/opt/On/electron' '/x/gate.cjs'",
    );
    expect(hookCommand("C:\\On\\On.exe", "C:\\x\\gate.cjs", "win32")).toBe(
      'set "ELECTRON_RUN_AS_NODE=1"&& "C:\\On\\On.exe" "C:\\x\\gate.cjs"',
    );
  });

  it("refuses a BROWSER command agy would split", () => {
    expect(browserCommand("/opt/On/electron", "/x/browser.cjs", "linux")).toBe("'/opt/On/electron' '/x/browser.cjs' %s");
    expect(() => browserCommand("/opt/a:b/electron", "/x/browser.cjs", "linux")).toThrow();
    expect(browserCommand("C:\\On\\On.exe", "C:\\x\\b.cjs", "win32")).toContain("%s");
  });

  it("spots profile configs that would add hooks or MCP servers", () => {
    expect(configAddsSomething("", "hooks")).toBe(false);
    expect(configAddsSomething("{}", "mcpServers")).toBe(false);
    expect(configAddsSomething('{"mcpServers":{}}', "mcpServers")).toBe(false);
    expect(configAddsSomething('{"mcpServers":{"x":{"command":"y"}}}', "mcpServers")).toBe(true);
    expect(configAddsSomething('{"gate":{"PreToolUse":[]}}', "hooks")).toBe(true);
    expect(configAddsSomething("{broken", "hooks")).toBe(true);
  });
});

describe("sign-in", () => {
  it("only opens Google's OAuth page", () => {
    const line = (url: string) => `OPENNETOPS_AGY_AUTH_URL ${JSON.stringify(url)}`;
    expect(parseAuthUrl(line("https://accounts.google.com/o/oauth2/auth?state=x"))).toBe(
      "https://accounts.google.com/o/oauth2/auth?state=x",
    );
    expect(parseAuthUrl(line("https://evil.example/accounts.google.com"))).toBeNull();
    expect(parseAuthUrl(line("http://accounts.google.com/"))).toBeNull();
    expect(parseAuthUrl("I1121 some agy log line")).toBeNull();
  });
});

describe("messages and tools", () => {
  it("keeps a leading slash from running an agy command", () => {
    const out = neutralizeSlash([{ type: "text", text: "/browser open x" }]);
    expect(out[0]).toEqual({ type: "text", text: "\u200b/browser open x" });
    const image = { type: "image" as const, mimeType: "image/png", data: "AA" };
    expect(neutralizeSlash([image, { type: "text", text: "  /goal" }])[1]).toEqual({ type: "text", text: "\u200b  /goal" });
    const plain = [{ type: "text" as const, text: "show /interfaces" }];
    expect(neutralizeSlash(plain)).toBe(plain);
  });

  it("drops agy's toolSummary from arguments", () => {
    expect(cleanArgs({ device: "r1", toolSummary: "Show r1" })).toEqual({ device: "r1" });
    expect(cleanArgs(null)).toEqual({});
  });

  it("serves MCP initialize, tools/list and tools/call", async () => {
    const host = {
      tools: () => [
        { name: "list_devices", description: "List devices", parameters: { type: "object", properties: {} } },
      ],
      callTool: vi.fn(async () => ({ content: [{ type: "text" as const, text: "r1" }] })),
    };
    const init = await handleMcpMessage(host, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    });
    expect(init?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "opennetops" } });
    const unknownVersion = await handleMcpMessage(host, { id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect((unknownVersion?.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");

    expect(await handleMcpMessage(host, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();

    const list = await handleMcpMessage(host, { id: 3, method: "tools/list" });
    expect(list?.result).toEqual({
      tools: [{ name: "list_devices", description: "List devices", inputSchema: { type: "object", properties: {} } }],
    });

    const call = await handleMcpMessage(host, {
      id: 4,
      method: "tools/call",
      params: { name: "list_devices", arguments: { toolSummary: "x" } },
    });
    expect(host.callTool).toHaveBeenCalledWith("list_devices", { toolSummary: "x" });
    expect(call?.result).toEqual({ content: [{ type: "text", text: "r1" }], isError: false });

    const unknown = await handleMcpMessage(host, { id: 5, method: "resources/list" });
    expect(unknown?.error?.code).toBe(-32601);
  });
});

describe("agy version", () => {
  it("parses agy --version", () => {
    expect(parseVersion("1.5.14\n")).toBe("1.5.14");
    expect(parseVersion("agy v1.6.0")).toBe("1.6.0");
    expect(parseVersion("nonsense")).toBeNull();
  });
});

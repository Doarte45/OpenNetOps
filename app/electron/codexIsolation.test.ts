import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));

type Callback = (err: Error | null, stdout: string) => void;
let reply: { err: Error | null; stdout: string } = { err: null, stdout: "[]" };
vi.mock("node:child_process", () => ({
  execFile: (_cli: string, _args: string[], _opts: object, cb: Callback) => cb(reply.err, reply.stdout),
}));

const { isolationArgs } = await import("./codexIsolation");

describe("isolationArgs", () => {
  beforeEach(() => {
    reply = { err: null, stdout: "[]" };
  });

  it("disables each configured MCP server", async () => {
    reply.stdout = JSON.stringify([{ name: "node_repl" }, { name: "docs" }]);
    const args = await isolationArgs("codex");
    expect(args).toContain('mcp_servers.node_repl={command="true",enabled=false}');
    expect(args).toContain('mcp_servers.docs={command="true",enabled=false}');
  });

  it("works when no MCP servers are configured", async () => {
    const args = await isolationArgs("codex");
    expect(args.some((a) => a.startsWith("mcp_servers."))).toBe(false);
    expect(args).toContain("project_doc_max_bytes=0");
  });

  it("fails closed when `codex mcp list` errors", async () => {
    reply.err = new Error("exit 1");
    await expect(isolationArgs("codex")).rejects.toThrow(/couldn't read Codex's MCP server list/);
  });

  it("fails closed when the output isn't parseable", async () => {
    reply.stdout = "Error: config.toml is invalid";
    await expect(isolationArgs("codex")).rejects.toThrow(/couldn't read Codex's MCP server list/);
  });

  it("fails closed when the output isn't a list of named servers", async () => {
    reply.stdout = JSON.stringify({ servers: [] });
    await expect(isolationArgs("codex")).rejects.toThrow(/couldn't read/);
    reply.stdout = JSON.stringify([{ id: 1 }]);
    await expect(isolationArgs("codex")).rejects.toThrow(/couldn't read/);
  });

  it("refuses a server it can't switch off", async () => {
    reply.stdout = JSON.stringify([{ name: "my server" }]);
    await expect(isolationArgs("codex")).rejects.toThrow(/can't switch off/);
  });
});

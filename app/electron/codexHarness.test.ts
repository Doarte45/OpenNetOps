import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const userData = mkdtempSync(join(tmpdir(), "onops-codex-"));
vi.mock("electron", () => ({
  app: { getPath: () => userData, getVersion: () => "0.0.0" },
  BrowserWindow: {},
  dialog: {},
  ipcMain: { handle: () => {} },
}));

const { effortFor } = await import("./codexHarness");
const { mcpDisableArg } = await import("./codexIsolation");
const { toCatalogModel } = await import("./codexCatalog");
const { parseVersion } = await import("./codexCli");
const { olderThan } = await import("./cliLocator");

describe("codex catalog", () => {
  it("maps app-server models onto catalog entries", () => {
    const m = toCatalogModel({
      id: "gpt-6-luna",
      model: "gpt-6-luna",
      displayName: "GPT-6-Luna",
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
      defaultReasoningEffort: "medium",
      inputModalities: ["text", "image"],
      isDefault: true,
    });
    expect(m).toMatchObject({
      id: "gpt-6-luna",
      name: "GPT-6-Luna",
      reasoning: true,
      reasoningEfforts: ["low", "high"],
      reasoningDefault: "medium",
      // No "none" effort: reasoning can't be turned off.
      reasoningMandatory: true,
      vision: true,
      inputPrice: null,
    });
  });

  it("allows turning reasoning off only when the model lists none", () => {
    const m = toCatalogModel({
      id: "x",
      model: "x",
      displayName: "X",
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: "none" }, { reasoningEffort: "low" }],
      defaultReasoningEffort: "low",
      inputModalities: ["text"],
      isDefault: false,
    });
    expect(m.reasoningMandatory).toBe(false);
    expect(m.vision).toBe(false);
  });

  it("maps thinking levels to efforts", () => {
    expect(effortFor("off")).toBe("none");
    expect(effortFor("xhigh")).toBe("xhigh");
  });
});

describe("MCP isolation", () => {
  it("replaces a server with a disabled stub under its bare name", () => {
    // Quoting the key would create a separate server named "node_repl" (with
    // the quotes) and leave the real one running.
    expect(mcpDisableArg("node_repl")).toBe('mcp_servers.node_repl={command="true",enabled=false}');
    expect(mcpDisableArg("cua-repl2")).toBe('mcp_servers.cua-repl2={command="true",enabled=false}');
  });

  it("refuses names that can't be a bare key", () => {
    expect(mcpDisableArg("my server")).toBeNull();
    expect(mcpDisableArg('x"y')).toBeNull();
    expect(mcpDisableArg("a.b")).toBeNull();
  });
});

describe("codex version", () => {
  it("parses codex --version", () => {
    expect(parseVersion("codex-cli 0.170.0\n")).toBe("0.170.0");
    expect(parseVersion("nonsense")).toBeNull();
  });

  it("compares versions", () => {
    expect(olderThan("0.169.9", "0.170.0")).toBe(true);
    expect(olderThan("0.170.0", "0.170.0")).toBe(false);
    expect(olderThan("1.0.0", "0.170.0")).toBe(false);
  });
});

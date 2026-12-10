import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { Plugin } from "vite";

// Content-Security-Policy for the packaged renderer. Model output is
// rendered in this page, so nothing may load from or report to the network
// except the local sidecar (HTTP, and the WebSocket of a Terminal session). Build-only: the dev server needs inline scripts
// (React Refresh) and a websocket that this policy would block.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src http://127.0.0.1:* ws://127.0.0.1:*",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function cspPlugin(): Plugin {
  return {
    name: "opennetops-csp",
    apply: "build",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: CSP },
        injectTo: "head-prepend",
      },
    ],
  };
}

// Bundling drops the Agent SDK's leading comment, which carries Anthropic's
// copyright and the terms the SDK is used under (see THIRD_PARTY_NOTICES.md).
// Read that line and the version from the installed SDK and put them back at
// the top of main.js. Fails the build rather than ship the SDK without it.
function agentSdkBanner(): string {
  const entry = createRequire(resolve(__dirname, "package.json")).resolve(
    "@anthropic-ai/claude-agent-sdk",
  );
  const notice = readFileSync(entry, "utf8")
    .split("\n", 10)
    .find((line) => line.startsWith("// (c) Anthropic PBC"));
  if (!notice) throw new Error(`No Anthropic copyright line at the top of ${entry}`);
  const { version } = JSON.parse(readFileSync(join(dirname(entry), "package.json"), "utf8")) as {
    version: string;
  };
  return `// Bundles @anthropic-ai/claude-agent-sdk ${version}:\n${notice}`;
}

export default defineConfig({
  // Main and preload externalize node_modules (electron-vite's default
  // build.externalizeDeps) except where main excludes some below; the
  // renderer is fully bundled.
  main: {
    build: {
      // The Agent SDK (and zod, for its tool schemas) is bundled so the
      // packaged app still needs no node_modules. Only its JS is: the Claude
      // Code binary it can also install is never shipped; main runs the
      // user's own install.
      // electron-updater (electron/appUpdater.ts) is bundled for the same reason.
      externalizeDeps: { exclude: ["@anthropic-ai/claude-agent-sdk", "zod", "electron-updater"] },
      outDir: "out/main",
      lib: { entry: resolve(__dirname, "electron/main.ts"), formats: ["es"] },
      rolldownOptions: { output: { entryFileNames: "main.js", banner: agentSdkBanner() } },
    },
  },
  preload: {
    build: {
      outDir: "out/preload",
      lib: {
        entry: resolve(__dirname, "electron/preload.ts"),
        formats: ["cjs"],
      },
      rolldownOptions: { output: { entryFileNames: "preload.cjs" } },
    },
  },
  renderer: {
    root: ".",
    plugins: [react(), cspPlugin()],
    build: {
      outDir: "out/renderer",
      minify: true,
      cssMinify: true,
      rolldownOptions: { input: resolve(__dirname, "index.html") },
    },
  },
});

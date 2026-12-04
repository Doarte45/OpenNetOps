import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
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

export default defineConfig({
  // Main and preload externalize node_modules (electron-vite's default
  // build.externalizeDeps); the renderer is fully bundled.
  main: {
    build: {
      outDir: "out/main",
      lib: { entry: resolve(__dirname, "electron/main.ts"), formats: ["es"] },
      rolldownOptions: { output: { entryFileNames: "main.js" } },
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

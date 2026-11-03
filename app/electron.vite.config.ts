import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    // The Agent SDK (and zod, for its tool schemas) is bundled so the packaged
    // app still needs no node_modules. Only its JS is: the Claude Code binary
    // it can also install is never shipped; main runs the user's own install.
    plugins: [externalizeDepsPlugin({ exclude: ["@anthropic-ai/claude-agent-sdk", "zod"] })],
    build: {
      outDir: "out/main",
      lib: { entry: resolve(__dirname, "electron/main.ts"), formats: ["es"] },
      rollupOptions: { output: { entryFileNames: "main.js" } },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: "out/preload",
      lib: {
        entry: resolve(__dirname, "electron/preload.ts"),
        formats: ["cjs"],
      },
      rollupOptions: { output: { entryFileNames: "preload.cjs" } },
    },
  },
  renderer: {
    root: ".",
    plugins: [react()],
    build: {
      outDir: "out/renderer",
      rollupOptions: { input: resolve(__dirname, "index.html") },
    },
  },
});

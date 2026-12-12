// The web demo: the renderer with in-page fakes for the preload bridge and
// the sidecar (demo/). site/scripts/build-demo.mjs builds it into the site.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(import.meta.dirname, "demo"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, "out/demo"),
    emptyOutDir: true,
    target: "es2022",
    // The renderer is one app; the site loads it only on "Try it live".
    chunkSizeWarningLimit: 2000,
  },
});

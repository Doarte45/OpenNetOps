// The project site, served from GitHub Pages at doarte45.github.io/OpenNetOps/.
// Every internal link goes through import.meta.env.BASE_URL, so moving to a
// custom domain only means changing `site` and dropping `base`.
// The theme tokens, fonts and device symbols are imported from ../app, so the
// dev server must be allowed to read the repo root.
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { defineConfig } from "astro/config";

const DEMO_DIR = resolve(import.meta.dirname, "public/demo");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

/** In dev, serve /demo/ straight from disk. Every demo build (npm run demo,
 *  scripts/check.sh, the git hooks) replaces public/demo/ with new file names,
 *  and the dev server only knows the public files it found at startup: without
 *  this, a rebuild 404s the demo's chunks until the server restarts. */
function demoFromDisk() {
  return {
    name: "demo-from-disk",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = decodeURIComponent((req.url ?? "").split("?")[0]);
        const at = path.indexOf("/demo/");
        if (at < 0) return next();
        const file = resolve(DEMO_DIR, "." + path.slice(at + "/demo".length).replace(/\/$/, "/index.html"));
        if (!file.startsWith(DEMO_DIR + sep)) return next();
        try {
          const body = await readFile(file);
          res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
          res.setHeader("Cache-Control", "no-cache");
          res.end(body);
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  site: "https://doarte45.github.io",
  base: "/OpenNetOps",
  trailingSlash: "ignore",
  vite: {
    plugins: [demoFromDisk()],
    server: { fs: { allow: [".."] } },
  },
});

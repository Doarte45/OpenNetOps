// The project site, served from GitHub Pages at doarte45.github.io/OpenNetOps/.
// Every internal link goes through import.meta.env.BASE_URL, so moving to a
// custom domain only means changing `site` and dropping `base`.
// The theme tokens, fonts and device symbols are imported from ../app, so the
// dev server must be allowed to read the repo root.
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://doarte45.github.io",
  base: "/OpenNetOps",
  trailingSlash: "ignore",
  vite: {
    server: { fs: { allow: [".."] } },
  },
});

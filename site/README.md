# site

The OpenNetOps project site: one Astro page, served from GitHub Pages at
`doarte45.github.io/OpenNetOps/`. Why it's built this way:
`docs/adr/0006-project-site.md`.

```sh
npm ci
npm run dev      # http://localhost:4321/OpenNetOps/
npm run check    # astro check
npm run build    # to dist/
```

Colors, fonts, device symbols and the icon come from `../app`, so restyle the
app's theme tokens rather than adding colors here.

## Screenshots

`src/assets/screenshots/` is generated from the real app; don't edit the
images by hand.

```sh
(cd ../app && npm run build)
npm run screenshots                                              # Simulator scenes
node --env-file=../.env scripts/capture-screenshots.mjs --gns3   # plus GNS3 scenes
```

The `--gns3` run needs `gns3ip`, `gns3username` and `gns3password` in the
environment. It builds (or reuses) a project named `opennetops-site-demo` on
that server, starts some of its Nodes for the shots and stops them afterwards.
Review the images before committing them.

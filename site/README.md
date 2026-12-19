# site

The OpenNetOps project site: one Astro page, served from GitHub Pages at
`opennetops.com`, with the demo at `opennetops.com/demo/`. Why it's built this way:
`docs/adr/0006-project-site.md`.

```sh
(cd ../app && npm ci)   # the site embeds the app's web demo
npm ci
npm run dev      # http://localhost:4321/
npm run check    # astro check
npm run build    # to dist/
```

Colors, fonts, device symbols and the icon come from `../app`, so restyle the
app's theme tokens rather than adding colors here.

## The live demo

The hero's **Try it live** links to `/demo/`: the real app's renderer, built
from `../app/demo/` (`npm run demo`, which `dev` and `build` run first, into
the gitignored `public/demo/`). There, in-page fakes replace Electron's
preload bridge and the sidecar, and `window.api.unavailable` makes the app
hide or disable what needs the desktop (`app/src/lib/features.ts`).

- **Scenarios:** each suggestion an empty Thread offers
  (`app/src/agent/suggestions.ts`) is a scripted conversation in
  `app/demo/scenarios.ts`, on the example Topology. The screenshots replay
  the same turns (`scripts/lib/replay.mjs`).
- **Device output** comes from `app/demo/devices.json`, recorded from the
  real Simulator, including the State panel's check (its summary is
  scripted too).
- **The canvas is view-only** (`app/demo/lock.ts`), so the recordings stay
  true. As in the app, every Thread shares the one network: once the fix
  has run, the scenarios that run commands point to the banner's **Reset
  demo**, which reloads the page (the original example, no Threads).
- **Narrow screens** (under 900px) get a note and the hero screenshot
  instead of the app.

A running `astro dev` serves `/demo/` straight from `public/demo/`
(`astro.config.mjs`), so `npm run demo` is enough after changing the demo; reload
the page. After changing a Scenario or the Simulator, re-record:

```sh
(cd ../app && npm run build)
node scripts/record-demo-devices.mjs
```

`npm test` in `app/` checks the recording against the Scenarios.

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

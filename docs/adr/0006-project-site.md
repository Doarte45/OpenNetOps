# The project site is an Astro page in `site/` that borrows the app's theme and is illustrated by the real app

OpenNetOps' public site is a single landing page built with Astro in `site/`, deployed to GitHub Pages at `opennetops.com` by `.github/workflows/pages.yml`. It imports the app's theme tokens (`app/src/theme/dark.css` and `light.css`), fonts, device symbols and icon directly from `app/`, so it looks like the app and changes with it: dark by default, with the same system → light → dark toggle. It never imports the app's `styles/`, which assume a full-window app shell.

Its screenshots come from `site/scripts/capture-screenshots.mjs`, which drives the built app headless over CDP and writes each scene in both themes. The agent in them is scripted: the script answers the renderer's chat-completion requests itself, so the tool calls, the Simulator, **Approval** and the audit record are real, but no API key or LLM is involved and every run gives the same pictures. The Simulator scenes use the example **Topology**; the opt-in `--gns3` scenes use a dedicated demo project on a GNS3 server reached through a local forward, so no server address, other project, credential or **Vault** content appears.

## Considered options

- **Copy the tokens into the site** with a check against drift: one more thing to keep in step, for no gain while the site and the app share a repo.
- **A separate repo or the `gh-pages` branch flow**: the site couldn't import from `app/` and would ship outside the reviewed pull-request flow.
- **Hand-taken screenshots**: quicker once, but they go stale with every UI change and can't be retaken the same way by someone else.
- **Starlight docs from the start**: user docs written before the alpha settles would go stale fast; the page is laid out to grow into them later.

## Consequences

- Changing a theme token, a symbol or the icon changes the site too; `scripts/check.sh` builds the site whenever those or `site/` differ from `origin/main`.
- After a visible UI change, rerun the capture script (with `--gns3` when the lab is reachable), review the images and commit them.
- The site's links go through Astro's `base`, so moving it to another host or path is a config change.
- Every push to `main` that touches `site/` or `app/` redeploys the site; CI's `site` job checks the same build on pull requests.

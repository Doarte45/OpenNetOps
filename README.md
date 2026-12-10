# OpenNetOps

Agent-driven network operations harness. A desktop app (Electron) with a
GNS3-style topology editor where an LLM agent can inspect the diagram, edit
it, and run commands on your real devices over SSH — with config changes gated
behind in-UI approval.

## Architecture

```
Electron renderer (React + Pi agent)  ──HTTP──▶  FastAPI sidecar (Python + netmiko)  ──SSH──▶  devices
                                          │
                                          └──▶  /v1/chat/completions proxy ──▶ OpenRouter
```

The agent emits structured `run_commands` tool calls — `{device, mode, commands[]}`
batches — instead of writing scripts. The sidecar resolves each device's vendor
and credentials from the in-memory topology and runs the batches in parallel.
Config-mode batches are gated by a user approval step in chat.

All LLM traffic is proxied through the sidecar: the renderer authenticates
with a per-session bearer token, and the sidecar injects the OpenRouter key
server-side. The provider key never reaches the renderer.

## What the app does today

- **Topology editor** — drag/drop nodes from a palette, links with per-end
  interface auto-naming, inspector editing, annotations (text/shapes),
  undo/redo, copy/paste, context menus, automatic layout, and `.gns3`
  import (import-only; saving always writes `.onops`).
- **GNS3 server integration** — `File → Open from GNS3 server…` connects to
  a GNS3 server (address, optional username/password, remembered with the OS
  keyring), lists its projects, and opens one onto the canvas with real node
  positions, interface names and drawings. Each device's OS is detected from
  its node type, template and disk image (VyOS, MikroTik, Arista, Cisco
  IOS/XE/XR/NX-OS/ASA, Junos, Linux, VPCS…); anything unrecognised is picked
  once per template in the inspector and remembered. Devices are reached over
  their **GNS3 telnet console** by default, so no management IPs are needed;
  switch a device to SSH in the inspector once it has a reachable management
  address. The canvas shows live run state (stopped nodes are dimmed) and the
  inspector can start, stop and reload nodes. A credential picked for one node
  is applied to the other nodes from the same template. Edits are made in
  the GNS3 project too: dropping a device asks which GNS3 template to create
  it from, links use the node's real ports (a node with none free refuses
  the link), and moves, renames and deletes (with confirmation; undo
  recreates a deleted node blank) are pushed as they happen. Anything GNS3
  refuses is reported without rolling back the rest. **Refresh** re-reads
  the project to pick up changes made in the GNS3 GUI. A saved file remembers
  what it last agreed with GNS3, so on reopening, edits made while
  disconnected are pushed, changes made in GNS3 meanwhile are pulled in, and
  where both changed the same thing GNS3 wins (and you're told).
- **Agent chat** — the agent can list devices (including your current canvas
  selection), run show/config command batches, and edit the diagram
  (`generate_topology`, `add_nodes`, `add_links`, `remove_items`,
  `update_node`, `relayout`). Config batches require in-UI approval.
- **Readiness & validation** — the sidecar validates topology ingest and
  returns structured warnings; nodes render readiness dots and an
  `Issues (N)` panel links each problem to its node.
- **Credential manager** — `File → Manage credentials…` for CRUD on the
  encrypted credential store (PBKDF2 + Fernet, unlocked with a master
  password). No manual snippets needed.
- **Operation history** — every device-command execution (agent or
  quick-action) is recorded to a per-topology audit log with approval
  decision, status, duration, and full output.
- **Chat sessions** — persisted per-topology chats with rename/delete and
  auto-generated titles.
- **Model settings** — search every tool-capable OpenRouter model from the
  chat's model chip (favorites default to OpenRouter's `-latest` aliases, so
  they track new versions), pick a reasoning level, and store your API key
  in-app (encrypted with the OS keyring via Electron
  `safeStorage`). No `.env` needed.
- **Discoverability** — `Ctrl/Cmd+K` command palette, `?` / `F1` shortcut
  overlay, tooltips, and canvas empty-state hints.

## Layout

| Folder      | What's in it                                                        |
| ----------- | ------------------------------------------------------------------- |
| `app/`      | Electron + React frontend (canvas, chat, credential manager, …)     |
| `backend/`  | FastAPI sidecar: netmiko executor, credential store, LLM proxy      |
| `samples/`  | Example `.onops` topology                                           |
| `docs/`     | Alpha tester notes and architecture decision records (`docs/adr/`)  |
| `scripts/`, `tools/` | `check.sh` (the definition of passing) and the lint/import-boundary tooling |

The device symbols in `app/src/assets/symbols/` are the project's own
artwork, bundled at build time.

## Getting started

1. **Backend:** `cd backend && uv sync --all-extras` (needs [uv](https://docs.astral.sh/uv/); see `backend/README.md`)
2. **App:** `cd app && npm install && npm run dev`
3. **API key:** in the running app, open the model settings (toolbar) and
   paste your OpenRouter key (`sk-or-v1-...`). It is stored encrypted under
   the app's user-data directory — do **not** put it in a `.env`.
4. **Credentials (real devices only):** `File → Manage credentials…` after
   unlocking/creating a credential file. Simulated devices need none.

`npm install` in `app/` also enables the repo's git hooks, which run
`scripts/check.sh` (the definition of passing; see `AGENTS.md`).

### Packaged layout

In a packaged build the sidecar is a PyInstaller one-folder executable, so
testers don't need Python. `backend/packaging/` holds the spec and a build
script that freezes it to `backend/dist/opennetops-backend/` and smoke-tests
the result. electron-builder copies that folder to `<resources>/backend`, and
`main.ts` runs `opennetops-backend.exe` from there when `app.isPackaged`. In
dev, it still runs `python -m opennetops_backend.main` from `backend/.venv`.

Packaged builds also log main-process and sidecar output to
`<userData>/logs/main.log` (**Help → Open logs folder**).

### Updates

Packaged builds check GitHub Releases for a newer version at startup and
every 6 hours, and offer it in the app; nothing downloads until you click
**Update**. Turn the automatic check off in **Help** (the `?` overlay), where
**Check for updates** also checks on demand. To turn updates off entirely,
for example on a managed or air-gapped machine, start the app with
`OPENNETOPS_DISABLE_UPDATES=1`: it then never contacts GitHub.

The portable `.exe` updates to the new version's file name
(`OpenNetOps-<version>-portable.exe`) in the same folder and deletes the old
one, so a shortcut or pin to the old file has to be made again.

## Building a release

```sh
cd app   # PyInstaller comes with the backend's `uv sync --all-extras`
npm run dist        # Windows: freeze sidecar + build app + installers
npm run dist:app    # Windows: same, reusing the last sidecar build
npm run dist:linux  # Linux: freeze sidecar + AppImage + .deb
```

Each build has to run on its own OS, since the sidecar is frozen natively.
Output goes to `app/dist/`: on Windows an NSIS per-user installer
(`OpenNetOps-Setup-<version>.exe`) and a portable exe; on Linux an AppImage
and a `.deb`. The version comes from
`app/package.json`. Builds are unsigned (see `docs/ALPHA.md` for what testers
will see).

To publish, push a tag such as `v0.1.0-alpha.1`. `.github/workflows/release.yml`
runs `scripts/check.sh`, builds on Windows and Linux, and creates a draft GitHub
release with the installers attached; publishing the draft offers it to every
install (see `RELEASING.md`). Its notes are that version's section of
`CHANGELOG.md` followed by `docs/ALPHA.md`, so move **Unreleased** to the new
version before tagging.

The app icon is `app/build/icon.svg`. After editing it, run `npm run icon` to
regenerate `icon.png`, which electron-builder turns into the `.ico`.

## Tests

```sh
scripts/check.sh               # everything CI runs: lint, types, boundaries, vitest, pytest
cd backend && uv run pytest    # just the backend tests
cd app && npm test             # just the vitest suite
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the checks every change
must pass, and how to send a pull request. Report security problems privately
as described in [SECURITY.md](SECURITY.md). Everyone taking part agrees to the
[code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). The app bundles some third-party code under its own terms,
such as Anthropic's Claude Agent SDK; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Claude Code is a product of Anthropic. OpenNetOps is not affiliated with or
endorsed by Anthropic.

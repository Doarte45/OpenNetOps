# OpenNetOps V2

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
| `docs/`     | Project reviews / audits                                            |
| `spike/`    | Throwaway OpenRouter + Pi compatibility check (passed, gitignored)  |
| `gns3-gui/` | Vendored GNS3 source — reference only (gitignored, no runtime use)  |

The device symbols actually shipped with the app are the ones in
`app/src/assets/symbols/` (bundled at build time). `gns3-gui/` is kept around
just as a reference for the larger upstream symbol library and for `.gns3`
import work.

## Getting started

1. **Backend:** `cd backend && python -m venv .venv && .venv\Scripts\python -m pip install -e ".[dev]"` (see `backend/README.md`)
2. **App:** `cd app && npm install && npm run dev`
3. **API key:** in the running app, open the model settings (toolbar) and
   paste your OpenRouter key (`sk-or-v1-...`). It is stored encrypted under
   the app's user-data directory — do **not** put it in a `.env`.
4. **Credentials (real devices only):** `File → Manage credentials…` after
   unlocking/creating a credential file. Fake-vendor devices need none.

### Packaged layout

There is no installer yet, but the main process already resolves the backend
in a packaged-aware way: in dev it uses `<repo>/backend` (with
`backend/.venv`); when `app.isPackaged` it expects the backend tree — the
`opennetops_backend/` package plus its `.venv/` — copied verbatim to
`<resources>/backend`. A future installer must produce that layout.

## Tests

```powershell
# backend (also works from the repo root — the root pytest.ini limits
# collection to backend/tests, skipping the vendored gns3-gui tests)
cd backend
.venv\Scripts\python -m pytest

# frontend
cd app
npm run typecheck
npm run test   # vitest unit tests (history-store pruning)
```

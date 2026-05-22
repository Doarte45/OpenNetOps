# OpenNetOps V2

Agent-driven network operations harness. A desktop app (Electron) where an LLM
agent can inspect and modify your devices over SSH, with a topology editor
modelled on GNS3.

## Architecture

```
Electron renderer (React + Pi agent)  ──HTTP──▶  FastAPI sidecar (Python + netmiko)  ──SSH──▶  devices
```

The agent emits structured `run_commands` tool calls — `{device, mode, commands[]}`
batches — instead of writing scripts. The sidecar resolves each device's vendor
and credentials from the in-memory topology and runs the batches in parallel.
Config-mode batches are gated by a user approval modal.

## Layout

| Folder      | What's in it                                               |
| ----------- | ---------------------------------------------------------- |
| `app/`      | Electron + React frontend (Phase 2)                        |
| `backend/`  | FastAPI sidecar with netmiko executor (Phase 1)            |
| `samples/`  | Example `.onops` topology you can load before the editor   |
| `spike/`    | Throwaway OpenRouter + Pi compatibility check (passed)     |
| `gns3-gui/` | Vendored GNS3 source — reference only (gitignored, no runtime use) |

The device symbols actually shipped with the app are the ones in
`app/src/assets/symbols/` (bundled at build time). `gns3-gui/` is kept around
just as a reference for the larger upstream symbol library and for any future
`.gns3` import work.

## Getting started

1. **Backend:** `cd backend && python -m venv .venv && .venv\Scripts\python -m pip install -e ".[dev]"` (see `backend/README.md`)
2. **API key:** put `OPENROUTER_API_KEY=sk-or-v1-...` in a `.env` at the repo root
3. **App:** `cd app && npm install && npm run dev`

## Phases

- [x] **Phase 1** — backend slice (FastAPI + netmiko + creds + tests)
- [x] **Phase 2** — agent slice (Electron shell, chat, run_commands, approval gate)
- [ ] **Phase 3** — topology editor (React Flow canvas, node inspector)
- [ ] **Phase 4** — credential manager UI, output paging, polish

See `C:\Users\andre\.claude\plans\i-have-this-idea-imperative-sun.md` for the
full plan.

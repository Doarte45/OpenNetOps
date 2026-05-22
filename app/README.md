# OpenNetOps app (Electron + React)

Desktop shell for OpenNetOps. Renders the chat panel, manages the credential
unlock flow, and spawns the Python FastAPI sidecar that talks to devices via
netmiko.

## Prerequisites

- Node 18+
- The backend venv set up per `../backend/README.md`
- `OPENROUTER_API_KEY` in `../.env`

## Dev

```powershell
cd app
npm install
npm run dev
```

This launches electron-vite, which:
1. Spawns the Vite dev server for the renderer
2. Builds main + preload in watch mode
3. Boots Electron pointed at the dev server

The Electron main process locates `../backend/.venv/Scripts/python.exe` and
spawns the sidecar automatically. It reads `OPENROUTER_API_KEY` from the
project-root `.env`.

## What works in Phase 2

- Sidecar lifecycle (spawn / discover port + token / kill on quit)
- Credential file unlock (master password) — can create a new file
- Open a `.onops` topology file from disk
- Chat with the agent; it can call `list_devices` and `run_commands`
- Approval modal blocks any `mode: "config"` batch until the user clicks Approve

## What's NOT here yet

- Topology canvas / drag-and-drop editor (Phase 3)
- In-app credential manager UI (Phase 4) — for now, create the cred file with
  the snippet in `../samples/README.md`
- Tailwind / polish

## End-to-end check

See `../samples/README.md` for the gate test: load `Setup.onops`, point it at a
reachable VyOS VM, and ask the agent to inspect or configure it.

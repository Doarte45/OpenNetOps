# OpenNetOps app (Electron + React)

Desktop shell for OpenNetOps. Hosts the topology editor canvas, the agent
chat panel, the credential manager, and spawns the Python FastAPI sidecar
that talks to devices via netmiko and proxies LLM traffic to OpenRouter.

## Prerequisites

- Node.js 22
- The backend venv set up per `../backend/README.md`
- An OpenRouter API key — entered **in the app** (model settings), not in a
  `.env`. It's stored encrypted via Electron `safeStorage` and pushed to the
  sidecar at startup.

## Dev

```sh
cd app
npm install
npm run dev
```

This launches electron-vite, which:
1. Spawns the Vite dev server for the renderer
2. Builds main + preload in watch mode
3. Boots Electron pointed at the dev server

The Electron main process locates the backend venv's Python
(`../backend/.venv`) and spawns the sidecar automatically, discovering its port and bearer token from
the sidecar's first stdout line.

## What's here

- **Canvas** (`src/editor/`) — React Flow topology editor: palette drag/drop,
  links with per-vendor interface auto-naming, inspector, annotations,
  undo/redo, copy/paste, context menus (incl. per-vendor quick actions),
  auto-layout, readiness dots, validation panel, `.gns3` import (import-only).
- **Agent** (`src/agent/`) — Pi agent with tools to run device commands
  (config batches gated behind in-UI approval), inspect the topology, and
  edit the diagram. Persisted per-topology chat sessions with auto-titles,
  slash commands, model/reasoning selection, and an operation history panel.
- **Credentials** (`src/credentials/`) — unlock/create the encrypted store
  and full CRUD via `File → Manage credentials…`.
- **Electron main** (`electron/main.ts`) — sidecar lifecycle, sandboxed
  BrowserWindow, file open/save (main owns the save path; the renderer never
  passes filesystem paths), persisted chats/operations/settings under
  userData, and encrypted API-key storage.

## Checks

```sh
npm run typecheck   # or ../scripts/check.sh for everything CI runs
```

## End-to-end check

See `../samples/README.md`: open the example topology and ask the agent to
inspect or fix it. Its Devices are simulated, so it needs no credentials or
lab at all.

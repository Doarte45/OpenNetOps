# OpenNetOps backend

FastAPI sidecar that runs netmiko commands on behalf of the agent. Started by
the Electron app, but runs fine standalone for development and integration
testing against a real lab device (e.g. a VyOS VM in GNS3).

## Setup

Needs [uv](https://docs.astral.sh/uv/) (`pipx install uv`, or `winget install astral-sh.uv`).

```powershell
cd backend
uv sync --all-extras   # creates .venv from uv.lock (dev + packaging extras)
```

`uv.lock` pins every dependency and is what release builds install. After
changing dependencies in `pyproject.toml`, run `uv lock` and commit both
files; `scripts/check.sh` fails while they disagree. Locking only considers
releases at least 14 days old (`[tool.uv] exclude-newer`).

## Run tests

```powershell
# also works from the repo root — the root pytest.ini limits collection to
# backend/tests, skipping the vendored gns3-gui tests
.venv\Scripts\python -m pytest
```

## Freeze for packaging

```powershell
.venv\Scripts\python packaging\build_sidecar.py
```

This writes a PyInstaller one-folder build to `dist/opennetops-backend/`, then
checks that it announces a port and can import netmiko (`--self-test`). The
app's `npm run dist` runs this step for you.

## Run the sidecar standalone

```powershell
$env:OPENNETOPS_TOKEN = "dev-token"
$env:OPENNETOPS_CONTROL_TOKEN = "dev-control-token"
.venv\Scripts\python -m opennetops_backend.main --port 8765
```

On start the process prints a single JSON line to stdout — the Electron parent
parses this to discover the port and both bearer tokens:

```json
{"port": 8765, "token": "dev-token", "control_token": "dev-control-token"}
```

Every request after that must carry `Authorization: Bearer dev-token`, except
`POST /creds/unlock`, which takes `Bearer dev-control-token`. In the app only
Electron main holds the control token (the renderer gets `token` alone), so
only main decides which file the Vault is read from or created at. The path
must be absolute and local (no `\\host\share` network paths), and creating a
Vault never creates folders.

## End-to-end against a real device

1. Start the sidecar (above).
2. Unlock (or create) a credential file:
   ```powershell
   curl -X POST http://127.0.0.1:8765/creds/unlock `
     -H "Authorization: Bearer dev-control-token" `
     -H "Content-Type: application/json" `
     -d '{"path":"C:\\Users\\you\\dev-creds.enc","password":"hunter2","create_if_missing":true}'
   ```
3. Add a credential. In normal use, do this in the app via
   `File → Manage credentials…`. When driving the sidecar standalone, either
   use the credential CRUD endpoints (`POST /creds`, see table below) or a
   short Python snippet:
   ```powershell
   .venv\Scripts\python -c "from pathlib import Path; from opennetops_backend.creds import CredentialStore, Credential; s = CredentialStore.unlock(Path('dev-creds.enc'), 'hunter2'); s.put('lab-default', Credential(username='vyos', password='vyos'))"
   ```
4. Push a topology document (the JSON content of a `.onops` file):
   ```powershell
   curl -X POST http://127.0.0.1:8765/topology `
     -H "Authorization: Bearer dev-token" `
     -H "Content-Type: application/json" `
     -d '{"document": <contents of your .onops file>}'
   ```
5. Run a command:
   ```powershell
   curl -X POST http://127.0.0.1:8765/execute `
     -H "Authorization: Bearer dev-token" `
     -H "Content-Type: application/json" `
     -d '{"batches":[{"device":"VyOS-1","mode":"show","commands":["show version"]}]}'
   ```

## Endpoints

| Method | Path                     | Purpose                                              |
| ------ | ------------------------ | ---------------------------------------------------- |
| GET    | `/healthz`               | Liveness probe. No auth.                              |
| GET    | `/vendors`               | List supported vendor identifiers.                    |
| POST   | `/creds/unlock`          | Decrypt (or create) the credential file with a master password. Control token only. |
| GET    | `/creds`                 | List credential refs (usernames only, never passwords). |
| POST   | `/creds`                 | Create a credential.                                  |
| PUT    | `/creds/{ref}`           | Update a credential.                                  |
| DELETE | `/creds/{ref}`           | Delete a credential.                                  |
| POST   | `/config/openrouter-key` | Set/clear the in-memory OpenRouter key (pushed by Electron main). |
| POST   | `/v1/chat/completions`   | LLM proxy to OpenRouter; injects the key server-side. |
| POST   | `/topology`              | Push the current `.onops` document; returns `devices_indexed` + structured warnings. |
| POST   | `/test_connection`       | SSH-connect to a device and disconnect. Diagnostic.   |
| POST   | `/execute`               | Run command batches in parallel.                      |

All endpoints except `/healthz` require `Authorization: Bearer <token>`.

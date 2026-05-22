# OpenNetOps backend

FastAPI sidecar that runs netmiko commands on behalf of the agent. Started by
the Electron app, but runs fine standalone for development and integration
testing against a real lab device (e.g. the `VyOS-1` VM in `Setup.gns3`).

## Setup

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
```

## Run tests

```powershell
.venv\Scripts\python -m pytest
```

## Run the sidecar standalone

```powershell
$env:OPENNETOPS_TOKEN = "dev-token"
.venv\Scripts\python -m opennetops_backend.main --port 8765
```

On start the process prints a single JSON line to stdout — the Electron parent
parses this to discover the port and bearer token:

```json
{"port": 8765, "token": "dev-token"}
```

Every request after that must carry `Authorization: Bearer dev-token`.

## End-to-end against a real device

1. Start the sidecar (above).
2. Unlock (or create) a credential file:
   ```powershell
   curl -X POST http://127.0.0.1:8765/creds/unlock `
     -H "Authorization: Bearer dev-token" `
     -H "Content-Type: application/json" `
     -d '{"path":"./dev-creds.enc","password":"hunter2","create_if_missing":true}'
   ```
3. Add a credential by directly editing the store via a short Python snippet,
   or wait for the credential-manager UI (Phase 4). For now:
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

| Method | Path               | Purpose                                            |
| ------ | ------------------ | -------------------------------------------------- |
| GET    | `/healthz`         | Liveness probe. No auth.                           |
| GET    | `/vendors`         | List supported vendor identifiers.                 |
| POST   | `/creds/unlock`    | Decrypt the credential file with a master password.|
| POST   | `/topology`        | Push the current `.onops` document to cache.       |
| POST   | `/test_connection` | SSH-connect to a device and disconnect. Diagnostic.|
| POST   | `/execute`         | Run command batches in parallel.                   |

All endpoints except `/healthz` require `Authorization: Bearer <token>`.

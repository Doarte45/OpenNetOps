"""FastAPI sidecar entrypoint.

Started by the Electron main process. Binds to 127.0.0.1 on a free port and
prints a JSON line `{port, token, control_token}` to stdout for the parent.
Requests carry `Authorization: Bearer <token>`, except POST /creds/unlock, which
takes the control token: only Electron main holds it, so only main picks the
Vault file.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import socket
import sys
import threading
from contextlib import asynccontextmanager
from typing import Any, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from . import console as console_module
from . import executor as executor_module
from . import terminal, vault_file
from .creds import Credential, CredentialStore, CredentialStoreError
from .executor import DEFAULT_CONN_TIMEOUT, Executor
from .gns3_nodes import Gns3Error, node_status
from .schemas import (
    BatchResultPayload,
    CredentialCreateRequest,
    CredentialListResponse,
    CredentialMeta,
    CredentialUpdateRequest,
    ExecuteRequest,
    ExecuteResponse,
    Gns3ConnectRequest,
    Gns3ConnectResponse,
    Gns3CreateLinkRequest,
    Gns3CreateNodeRequest,
    Gns3DeleteLinkRequest,
    Gns3DeleteNodeRequest,
    Gns3ImportRequest,
    Gns3NodeActionRequest,
    Gns3NodeStatus,
    Gns3Project,
    Gns3UpdateNodeRequest,
    OpenRouterKeyRequest,
    TestConnectionRequest,
    TestConnectionResponse,
    TopologyRequest,
    TopologyResponse,
    UnlockRequest,
)
from .topology import TopologyStore
from .vendors import supported_vendors

# Lazy module getters so cold startup skips httpx, uvicorn, and gns3/xml.
_HTTPX: Any = None
_UVICORN: Any = None
_GNS3_MOD: Any = None


def _httpx() -> Any:
    global _HTTPX
    if _HTTPX is None:
        import httpx as _mod

        _HTTPX = _mod
    return _HTTPX


def _gns3() -> Any:
    global _GNS3_MOD
    if _GNS3_MOD is None:
        from . import gns3 as _mod

        _GNS3_MOD = _mod
    return _GNS3_MOD


def __getattr__(name: str) -> Any:
    if name == "httpx":
        return _httpx()
    if name == "uvicorn":
        global _UVICORN
        if _UVICORN is None:
            import uvicorn as _mod

            _UVICORN = _mod
        return _UVICORN
    raise AttributeError(name)


class _NoCreds:
    """Stand-in CredentialStore that raises for every lookup.

    Used at startup so the executor is wired up immediately. Batches on
    Simulated devices skip credential resolution entirely; real-device batches will
    fail informatively until the user unlocks a real store.
    """

    def get(self, ref: str) -> Credential:
        raise KeyError(
            "credential store not unlocked — call POST /creds/unlock first "
            "(not required for simulated devices)"
        )

    def list_refs(self) -> list[str]:
        return []

# ---- state holders (populated in lifespan) -------------------------------

_TOKEN: str = ""
# Held by Electron main only (never handed to the renderer); gates the Vault path.
_CONTROL_TOKEN: str = ""
_TOPOLOGY = TopologyStore()
_CREDS: Optional[CredentialStore] = None
_EXECUTOR: Executor = Executor(_TOPOLOGY, _NoCreds())  # type: ignore[arg-type]
# OpenRouter API key, set at runtime by the Electron main process via
# POST /config/openrouter-key (in-app key only; not read from the environment).
_OPENROUTER_KEY: Optional[str] = None
# Pooled OpenRouter HTTP client, lazily initialized on first chat request.
_CHAT_CLIENT: Any = None
_CHAT_ACTIVE: int = 0
# Connected GNS3 controller, set by POST /gns3/connect.
_GNS3: Any = None


def _require_creds() -> CredentialStore:
    if _CREDS is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="credential store not unlocked")
    return _CREDS


def _require_executor() -> Executor:
    return _EXECUTOR


async def _auth(authorization: str = Header(default="")) -> None:
    expected = f"Bearer {_TOKEN}"
    if not _TOKEN or not secrets.compare_digest(authorization, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="bad token")


async def _control_auth(authorization: str = Header(default="")) -> None:
    expected = f"Bearer {_CONTROL_TOKEN}"
    if not _CONTROL_TOKEN or not secrets.compare_digest(authorization, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="bad control token")


# ---- app -----------------------------------------------------------------


def _warm_netmiko() -> None:
    """Pre-load netmiko off the startup path.

    The import is deferred (see _probe and executor._connect_handler) so the
    sidecar can announce its port and the unlock modal can appear quickly. This
    daemon thread warms the module/OS/.pyc caches during the idle window while
    the user reads the modal, so their first real device connection is fast too.
    Best-effort: real use still imports lazily if this hasn't finished.
    """
    try:
        import netmiko  # noqa: F401
    except Exception:
        pass


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _GNS3, _CHAT_CLIENT
    # Delay warming slightly so netmiko's import doesn't contend for the GIL
    # while Electron runs initial /healthz, /config, and /topology handshakes.
    warm_timer = threading.Timer(0.8, _warm_netmiko)
    warm_timer.daemon = True
    warm_timer.start()
    yield
    warm_timer.cancel()
    _EXECUTOR.close()
    for client_attr in ("_GNS3", "_CHAT_CLIENT"):
        client = globals()[client_attr]
        if client is not None:
            globals()[client_attr] = None
            try:
                await client.aclose()
            except Exception:
                pass


app = FastAPI(title="OpenNetOps backend", lifespan=lifespan)
terminal.install(app, _TOPOLOGY, auth=Depends(_auth), token=lambda: _TOKEN, creds=lambda: _CREDS, busy=lambda n: _EXECUTOR.busy(n))

# In dev mode the Electron renderer is served from a Vite dev origin
# (http://localhost:5173) while the sidecar listens on 127.0.0.1, so the
# browser does a CORS preflight on every request that carries the bearer
# token. We accept any localhost / 127.0.0.1 origin and any port: the bearer
# token authorizes requests, and the sidecar binds to loopback only. A
# packaged renderer loads via loadFile, and Chromium sends `Origin: null` (or
# bare `file://`) for file: pages, so those are allowed too.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(null|file://|https?://(localhost|127\.0\.0\.1)(:\d+)?)$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/vendors", dependencies=[Depends(_auth)])
async def vendors() -> dict[str, list[str]]:
    return {"vendors": supported_vendors()}


@app.post("/creds/unlock", dependencies=[Depends(_control_auth)])
async def unlock_creds(req: UnlockRequest) -> dict[str, list[str]]:
    global _CREDS

    try:
        # Off the event loop so other requests (status polls, the chat stream)
        # aren't stalled by PBKDF2 (600k iterations).
        store = await asyncio.to_thread(
            vault_file.open_vault, req.path, req.password, req.create_if_missing
        )
    except CredentialStoreError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _CREDS = store
    _rewire_executor()
    return {"refs": store.list_refs()}


@app.post("/config/openrouter-key", dependencies=[Depends(_auth)])
async def set_openrouter_key(req: OpenRouterKeyRequest) -> dict[str, bool]:
    """Set (or clear) the OpenRouter API key held in memory by the sidecar.

    The Electron main process owns the encrypted key at rest and pushes it here
    at startup and on every change, so the renderer never holds it. An empty or
    missing key clears it.
    """
    global _OPENROUTER_KEY
    key = (req.key or "").strip()
    _OPENROUTER_KEY = key or None
    return {"hasKey": _OPENROUTER_KEY is not None}


def _cred_metas(store: CredentialStore) -> list[CredentialMeta]:
    metas: list[CredentialMeta] = []
    for ref in store.list_refs():
        cred = store.get(ref)
        metas.append(
            CredentialMeta(
                ref=ref,
                username=cred.username,
                has_enable_password=bool(cred.enable_password),
            )
        )
    return metas


def _rewire_executor() -> None:
    """Point the executor at the current credential store. Updated in place:
    a new Executor would drop the per-device locks (and the parallelism
    bound) that in-flight sessions hold."""
    if _CREDS is not None:
        _EXECUTOR.set_creds(_CREDS)


async def _store_write(fn) -> None:
    """Run a credential-store write off the event loop, turning a disk failure
    into an HTTP error (the in-memory store changes only once the write succeeds)."""
    try:
        await asyncio.to_thread(fn)
    except CredentialStoreError as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/creds", dependencies=[Depends(_auth)], response_model=CredentialListResponse)
async def list_creds() -> CredentialListResponse:
    return CredentialListResponse(refs=_cred_metas(_require_creds()))


@app.post("/creds", dependencies=[Depends(_auth)], response_model=CredentialListResponse)
async def create_cred(req: CredentialCreateRequest) -> CredentialListResponse:
    store = _require_creds()
    if req.ref in store.list_refs():
        raise HTTPException(status_code=409, detail=f"credential ref already exists: {req.ref}")
    cred = Credential(
        username=req.username, password=req.password, enable_password=req.enable_password or None
    )
    await _store_write(lambda: store.put(req.ref, cred))
    return CredentialListResponse(refs=_cred_metas(store))


@app.put("/creds/{ref}", dependencies=[Depends(_auth)], response_model=CredentialListResponse)
async def update_cred(ref: str, req: CredentialUpdateRequest) -> CredentialListResponse:
    store = _require_creds()
    try:
        existing = store.get(ref)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
    if req.clear_enable_password:
        new_enable: Optional[str] = None
    elif req.enable_password is not None:
        new_enable = req.enable_password or None
    else:
        new_enable = existing.enable_password
    cred = Credential(
        username=req.username if req.username is not None else existing.username,
        password=req.password if req.password is not None else existing.password,
        enable_password=new_enable,
    )
    await _store_write(lambda: store.put(ref, cred))
    return CredentialListResponse(refs=_cred_metas(store))


@app.delete("/creds/{ref}", dependencies=[Depends(_auth)], response_model=CredentialListResponse)
async def delete_cred(ref: str) -> CredentialListResponse:
    store = _require_creds()
    if ref not in store.list_refs():
        raise HTTPException(status_code=404, detail=f"unknown credential ref: {ref}")
    await _store_write(lambda: store.delete(ref))
    return CredentialListResponse(refs=_cred_metas(store))


@app.post("/topology", dependencies=[Depends(_auth)], response_model=TopologyResponse)
async def set_topology(req: TopologyRequest) -> TopologyResponse:
    count, warnings = _TOPOLOGY.load(req.document)
    return TopologyResponse(devices_indexed=count, warnings=warnings)


# Backstop for the whole probe (connect + banner + auth); netmiko's own
# conn_timeout is the primary guard. Module-level so tests can shrink it.
TEST_CONNECTION_TIMEOUT = DEFAULT_CONN_TIMEOUT + 15


@app.post(
    "/test_connection",
    dependencies=[Depends(_auth)],
    response_model=TestConnectionResponse,
)
async def test_connection(req: TestConnectionRequest) -> TestConnectionResponse:
    try:
        device = _TOPOLOGY.get(req.device)
    except KeyError as e:
        return TestConnectionResponse(ok=False, error=str(e))
    if device.simulated:
        return TestConnectionResponse(ok=True)
    # Same fail-fast as the executor: these consoles always ask for a login.
    login_error = executor_module.console_login_error(device)
    if login_error:
        return TestConnectionResponse(ok=False, error=login_error)
    cred: Optional[Credential] = None
    if device.credential_ref or device.transport != "console":
        if _CREDS is None:
            return TestConnectionResponse(
                ok=False,
                error="credential store not unlocked — unlock it to test this device",
            )
        try:
            cred = _CREDS.get(device.credential_ref)
        except KeyError as e:
            return TestConnectionResponse(ok=False, error=str(e))

    def _probe() -> None:
        # Goes through the executor's opener so SSH and console behave the
        # same here as for real commands, and tests can patch
        # `executor.ConnectHandler` the same way test_executor.py does.
        conn = executor_module.open_connection(
            device,
            cred.username if cred else None,
            cred.password if cred else None,
            cred.enable_password if cred else None,
            DEFAULT_CONN_TIMEOUT,
        )
        conn.disconnect()

    timeout = TEST_CONNECTION_TIMEOUT + (
        console_module.LOGIN_DEADLINE if device.transport == "console" else 0
    )
    try:
        # Through the executor's per-device lock, so a probe never opens a
        # session alongside a running batch (or an abandoned, timed-out one)
        # on the same device. netmiko's conn_timeout does the real work; the
        # timeout only bounds the API response if it misbehaves.
        await _EXECUTOR.run_exclusive(device.name, _probe, timeout)
    except asyncio.TimeoutError:
        return TestConnectionResponse(ok=False, error="connection test timed out")
    except Exception as e:
        return TestConnectionResponse(ok=False, error=str(e))
    return TestConnectionResponse(ok=True)


# ---- GNS3 ----------------------------------------------------------------


def _require_gns3() -> Any:
    if _GNS3 is None:
        raise HTTPException(status_code=409, detail="not connected to a GNS3 server")
    return _GNS3


@app.exception_handler(Gns3Error)
async def _gns3_error(_request: Request, e: Gns3Error) -> JSONResponse:
    """A failed GNS3 call is the server's fault, not the caller's: 502."""
    return JSONResponse(status_code=502, content={"detail": str(e)})


def _project_list(raw: list[dict[str, Any]]) -> list[Gns3Project]:
    out = [
        Gns3Project(
            project_id=p.get("project_id", ""),
            name=p.get("name") or "(unnamed)",
            status=p.get("status") or "unknown",
        )
        for p in raw
    ]
    return sorted(out, key=lambda p: p.name.lower())


def _status_list(nodes: list[dict[str, Any]]) -> list[Gns3NodeStatus]:
    return [
        Gns3NodeStatus(node_id=n.get("node_id", ""), name=n.get("name", ""), status=node_status(n))
        for n in nodes
    ]


@app.post("/gns3/connect", dependencies=[Depends(_auth)], response_model=Gns3ConnectResponse)
async def gns3_connect(req: Gns3ConnectRequest) -> Gns3ConnectResponse:
    global _GNS3
    gns3 = _gns3()
    url = gns3.Gns3Server.normalize_url(req.url)
    server = gns3.Gns3Server(
        url=url, username=(req.username or "").strip() or None, password=req.password
    )
    client = gns3.Gns3Client(server)
    try:
        version, projects = await asyncio.gather(client.version(), client.projects())
    except Exception:
        await client.aclose()
        raise
    if _GNS3 is not None:
        await _GNS3.aclose()
    _GNS3 = client
    return Gns3ConnectResponse(
        url=url, version=str(version.get("version", "?")), projects=_project_list(projects)
    )


@app.post("/gns3/disconnect", dependencies=[Depends(_auth)])
async def gns3_disconnect() -> dict[str, bool]:
    global _GNS3
    if _GNS3 is not None:
        await _GNS3.aclose()
    _GNS3 = None
    return {"ok": True}


@app.get("/gns3/projects", dependencies=[Depends(_auth)], response_model=list[Gns3Project])
async def gns3_projects() -> list[Gns3Project]:
    return _project_list(await _require_gns3().projects())


@app.post("/gns3/import", dependencies=[Depends(_auth)])
async def gns3_import(req: Gns3ImportRequest) -> dict[str, Any]:
    """Open a GNS3 project and return it as an `.onops` document."""
    return await _gns3().fetch_document(
        _require_gns3(), req.project_id, vendor_overrides=req.vendor_overrides
    )


@app.post("/gns3/projects/{project_id}/close", dependencies=[Depends(_auth)])
async def gns3_close_project(project_id: str) -> dict[str, bool]:
    """Close a project on the server (stops its nodes)."""
    await _require_gns3().close_project(project_id)
    return {"ok": True}


@app.get("/gns3/projects/{project_id}/status", dependencies=[Depends(_auth)], response_model=list[Gns3NodeStatus])
async def gns3_status(project_id: str) -> list[Gns3NodeStatus]:
    return _status_list(await _require_gns3().nodes(project_id))


@app.post("/gns3/nodes/action", dependencies=[Depends(_auth)], response_model=list[Gns3NodeStatus])
async def gns3_node_action(req: Gns3NodeActionRequest) -> list[Gns3NodeStatus]:
    client = _require_gns3()
    if req.node_ids is None:
        await client.project_action(req.project_id, req.action)
    else:
        # Cap VM starts more tightly than stops/reloads to avoid disk/CPU storms on lab hosts.
        sem = asyncio.Semaphore(2 if req.action == "start" else 5)
        async def _act(nid: str) -> None:
            async with sem:
                await client.node_action(req.project_id, nid, req.action)
        await asyncio.gather(*(_act(nid) for nid in req.node_ids))
    return _status_list(await client.nodes(req.project_id))


@app.get("/gns3/templates", dependencies=[Depends(_auth)])
async def gns3_templates() -> list[dict[str, Any]]:
    """Templates a node can be created from, with the OS each would get."""
    gns3 = _gns3()
    raw = await _require_gns3().templates(force=True)
    out = [gns3.template_summary(t) for t in raw]
    return sorted(out, key=lambda t: (t["builtin"], t["name"].lower()))


@app.post("/gns3/nodes/create", dependencies=[Depends(_auth)])
async def gns3_create_node(req: Gns3CreateNodeRequest) -> dict[str, Any]:
    """Create a node from a template and return it as an `.onops` node."""
    gns3 = _gns3()
    client = _require_gns3()
    node = await client.create_node_from_template(req.project_id, req.template_id, req.x, req.y)
    warning = None
    if req.name and req.name != node.get("name"):
        try:
            node = await client.update_node(req.project_id, node["node_id"], {"name": req.name})
        except Gns3Error as e:
            warning = f"created as {node.get('name')!r}; renaming failed: {e}"
    templates = await client.templates()
    template = next((t for t in templates if t.get("template_id") == req.template_id), None)
    entry = gns3.node_entry(node, template, client.server, req.project_id, req.vendor_overrides)
    return {"node": entry, "warning": warning}


@app.post("/gns3/nodes/update", dependencies=[Depends(_auth)])
async def gns3_update_node(req: Gns3UpdateNodeRequest) -> dict[str, Any]:
    client = _require_gns3()
    body = {k: v for k, v in {"name": req.name, "x": req.x, "y": req.y}.items() if v is not None}
    if not body:
        return {"name": None}
    node = await client.update_node(req.project_id, req.node_id, body)
    return {"name": (node or {}).get("name")}


@app.post("/gns3/nodes/delete", dependencies=[Depends(_auth)])
async def gns3_delete_node(req: Gns3DeleteNodeRequest) -> dict[str, bool]:
    client = _require_gns3()
    await client.delete_node(req.project_id, req.node_id)
    return {"ok": True}


@app.post("/gns3/links/create", dependencies=[Depends(_auth)])
async def gns3_create_link(req: Gns3CreateLinkRequest) -> dict[str, str]:
    client = _require_gns3()
    link = await client.create_link(
        req.project_id, [req.a.model_dump(), req.b.model_dump()]
    )
    return {"link_id": link["link_id"]}


@app.post("/gns3/links/delete", dependencies=[Depends(_auth)])
async def gns3_delete_link(req: Gns3DeleteLinkRequest) -> dict[str, bool]:
    client = _require_gns3()
    await client.delete_link(req.project_id, req.link_id)
    return {"ok": True}


OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"


def _get_chat_client() -> Any:
    global _CHAT_CLIENT, _CHAT_ACTIVE
    hx = _httpx()
    if _CHAT_CLIENT is None or type(_CHAT_CLIENT) is not hx.AsyncClient:
        _CHAT_CLIENT = hx.AsyncClient(timeout=hx.Timeout(300.0, connect=30.0))
        _CHAT_ACTIVE = 0
    return _CHAT_CLIENT


@app.post("/v1/chat/completions", dependencies=[Depends(_auth)])
async def chat_completions(request: Request) -> StreamingResponse:
    """LLM proxy so the renderer never holds the provider API key."""
    global _CHAT_CLIENT, _CHAT_ACTIVE
    api_key = _OPENROUTER_KEY
    if not api_key:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "OpenRouter API key not set — add it in Models settings.")

    body = await request.body()
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json", "HTTP-Referer": "https://opennetops.local", "X-Title": "OpenNetOps"}
    hx = _httpx()
    client = _get_chat_client()
    _CHAT_ACTIVE += 1
    try:
        req = client.build_request("POST", OPENROUTER_CHAT_URL, content=body, headers=headers)
        upstream = await client.send(req, stream=True)
    except BaseException as exc:
        if _CHAT_CLIENT is client:
            _CHAT_ACTIVE = max(0, _CHAT_ACTIVE - 1)
        if isinstance(exc, hx.HTTPError):
            if _CHAT_CLIENT is client and _CHAT_ACTIVE == 0:
                _CHAT_CLIENT = None
                await client.aclose()
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not reach OpenRouter — check your network connection.") from exc
        raise

    async def relay():
        global _CHAT_ACTIVE
        try:
            async for chunk in upstream.aiter_bytes():
                yield chunk
        finally:
            await upstream.aclose()
            if _CHAT_CLIENT is client:
                _CHAT_ACTIVE = max(0, _CHAT_ACTIVE - 1)

    return StreamingResponse(relay(), status_code=upstream.status_code, media_type=upstream.headers.get("content-type", "application/json"))


@app.post("/execute", dependencies=[Depends(_auth)], response_model=ExecuteResponse)
async def execute(req: ExecuteRequest) -> ExecuteResponse:
    results = await _require_executor().execute([b.model_dump() for b in req.batches])
    return ExecuteResponse(batches=[BatchResultPayload.model_validate(r) for r in results])


@app.post("/execute/stream", dependencies=[Depends(_auth)])
async def execute_stream(req: ExecuteRequest) -> StreamingResponse:
    """Run all batches concurrently over a single HTTP stream, emitting one
    NDJSON line `{"index": i, "batch": ...}` as each batch finishes."""
    executor = _require_executor()
    payloads = [b.model_dump() for b in req.batches]

    async def events():
        async for idx, result in executor.execute_stream(payloads):
            line = json.dumps({"index": idx, "batch": BatchResultPayload.model_validate(result).model_dump()})
            yield (line + "\n").encode("utf-8")
        yield b'{"done":true}\n'

    return StreamingResponse(events(), media_type="application/x-ndjson")


# ---- launcher ------------------------------------------------------------


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run() -> None:
    global _TOKEN, _CONTROL_TOKEN
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=0, help="0 = pick a free port")
    parser.add_argument(
        "--token",
        default=os.environ.get("OPENNETOPS_TOKEN"),
        help="shared bearer token; auto-generated if absent",
    )
    args = parser.parse_args()

    _TOKEN = args.token or secrets.token_urlsafe(32)
    _CONTROL_TOKEN = os.environ.get("OPENNETOPS_CONTROL_TOKEN") or secrets.token_urlsafe(32)
    if _CONTROL_TOKEN == _TOKEN:
        parser.error("OPENNETOPS_CONTROL_TOKEN must differ from the session token")
    port = args.port or _pick_free_port()

    # Announce ourselves to the parent process on stdout, one JSON line.
    announce = {"port": port, "token": _TOKEN, "control_token": _CONTROL_TOKEN}
    sys.stdout.write(json.dumps(announce) + "\n")
    sys.stdout.flush()

    __getattr__("uvicorn").run(app, host="127.0.0.1", port=port, log_level="info")


if __name__ == "__main__":
    run()

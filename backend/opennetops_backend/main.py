"""FastAPI sidecar entrypoint.

Started by the Electron main process. Binds to 127.0.0.1 on a free port and
prints a single JSON line to stdout with `{port, token}` so the parent can
discover both. Every request must carry `Authorization: Bearer <token>`.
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
from pathlib import Path
from typing import Any, Literal, Optional

import httpx
import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from . import executor as executor_module
from .creds import Credential, CredentialStore, CredentialStoreError
from .executor import DEFAULT_CONN_TIMEOUT, Executor
from .topology import TopologyStore, TopologyWarning
from .vendors import device_type_for, supported_vendors


class _NoCreds:
    """Stand-in CredentialStore that raises for every lookup.

    Used at startup so the executor is wired up immediately. Fake-vendor
    batches skip credential resolution entirely; real-device batches will
    fail informatively until the user unlocks a real store.
    """

    def get(self, ref: str) -> Credential:
        raise KeyError(
            "credential store not unlocked — call POST /creds/unlock first "
            "(not required for vendor:'fake' devices)"
        )

    def list_refs(self) -> list[str]:
        return []

# ---- state holders (populated in lifespan) -------------------------------

_TOKEN: str = ""
_TOPOLOGY = TopologyStore()
_CREDS: Optional[CredentialStore] = None
_EXECUTOR: Executor = Executor(_TOPOLOGY, _NoCreds())  # type: ignore[arg-type]
# OpenRouter API key, set at runtime by the Electron main process via
# POST /config/openrouter-key (in-app key only; not read from the environment).
_OPENROUTER_KEY: Optional[str] = None


def _require_creds() -> CredentialStore:
    if _CREDS is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="credential store not unlocked",
        )
    return _CREDS


def _require_executor() -> Executor:
    return _EXECUTOR


async def _auth(authorization: str = Header(default="")) -> None:
    expected = f"Bearer {_TOKEN}"
    if not _TOKEN or not secrets.compare_digest(authorization, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="bad token")


# ---- request / response models -------------------------------------------


class Batch(BaseModel):
    device: str
    mode: Literal["show", "config"] = "show"
    commands: list[str] = Field(min_length=1)


class ExecuteRequest(BaseModel):
    batches: list[Batch] = Field(min_length=1)


class CommandResultPayload(BaseModel):
    command: str
    output: str
    truncated: bool
    duration_ms: int


class BatchResultPayload(BaseModel):
    device: str
    mode: Literal["show", "config"]
    ok: bool
    error: Optional[str] = None
    results: list[CommandResultPayload] = []


class ExecuteResponse(BaseModel):
    batches: list[BatchResultPayload]


class TopologyRequest(BaseModel):
    document: dict[str, Any]


class TopologyResponse(BaseModel):
    devices_indexed: int
    warnings: list[TopologyWarning] = []


class TestConnectionRequest(BaseModel):
    device: str


class TestConnectionResponse(BaseModel):
    ok: bool
    error: Optional[str] = None


class UnlockRequest(BaseModel):
    path: str
    password: str
    create_if_missing: bool = False


class OpenRouterKeyRequest(BaseModel):
    key: Optional[str] = None


class CredentialMeta(BaseModel):
    ref: str
    username: str
    has_enable_password: bool


class CredentialListResponse(BaseModel):
    refs: list[CredentialMeta]


class CredentialCreateRequest(BaseModel):
    ref: str = Field(min_length=1)
    username: str = Field(min_length=1)
    password: str = Field(min_length=1)
    enable_password: Optional[str] = None


class CredentialUpdateRequest(BaseModel):
    # All optional: omitted = leave alone. `enable_password = ""` clears it.
    username: Optional[str] = None
    password: Optional[str] = None
    enable_password: Optional[str] = None
    clear_enable_password: bool = False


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
    threading.Thread(target=_warm_netmiko, daemon=True).start()
    yield


app = FastAPI(title="OpenNetOps backend", lifespan=lifespan)

# In dev mode the Electron renderer is served from a Vite dev origin
# (http://localhost:5173) while the sidecar listens on 127.0.0.1, so the
# browser does a CORS preflight on every request that carries the bearer
# token. We accept any localhost / 127.0.0.1 origin and any port — the bearer
# token is what actually authorizes requests, and the sidecar binds to the
# loopback interface only. A packaged renderer loads via loadFile, and
# Chromium sends `Origin: null` (or bare `file://`) for file: pages, so those
# are allowed too; the token remains the real gate.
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


@app.post("/creds/unlock", dependencies=[Depends(_auth)])
async def unlock_creds(req: UnlockRequest) -> dict[str, list[str]]:
    global _CREDS, _EXECUTOR
    path = Path(req.path)
    try:
        if not path.exists() and req.create_if_missing:
            path.parent.mkdir(parents=True, exist_ok=True)
            _CREDS = CredentialStore.create(path, req.password)
        else:
            _CREDS = CredentialStore.unlock(path, req.password)
    except CredentialStoreError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _EXECUTOR = Executor(_TOPOLOGY, _CREDS)
    return {"refs": _CREDS.list_refs()}  # type: ignore[union-attr]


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
    global _EXECUTOR
    if _CREDS is not None:
        _EXECUTOR = Executor(_TOPOLOGY, _CREDS)


@app.get(
    "/creds",
    dependencies=[Depends(_auth)],
    response_model=CredentialListResponse,
)
async def list_creds() -> CredentialListResponse:
    store = _require_creds()
    return CredentialListResponse(refs=_cred_metas(store))


@app.post(
    "/creds",
    dependencies=[Depends(_auth)],
    response_model=CredentialListResponse,
)
async def create_cred(req: CredentialCreateRequest) -> CredentialListResponse:
    store = _require_creds()
    if req.ref in store.list_refs():
        raise HTTPException(status_code=409, detail=f"credential ref already exists: {req.ref}")
    store.put(
        req.ref,
        Credential(
            username=req.username,
            password=req.password,
            enable_password=req.enable_password or None,
        ),
    )
    _rewire_executor()
    return CredentialListResponse(refs=_cred_metas(store))


@app.put(
    "/creds/{ref}",
    dependencies=[Depends(_auth)],
    response_model=CredentialListResponse,
)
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
    store.put(
        ref,
        Credential(
            username=req.username if req.username is not None else existing.username,
            password=req.password if req.password is not None else existing.password,
            enable_password=new_enable,
        ),
    )
    _rewire_executor()
    return CredentialListResponse(refs=_cred_metas(store))


@app.delete(
    "/creds/{ref}",
    dependencies=[Depends(_auth)],
    response_model=CredentialListResponse,
)
async def delete_cred(ref: str) -> CredentialListResponse:
    store = _require_creds()
    if ref not in store.list_refs():
        raise HTTPException(status_code=404, detail=f"unknown credential ref: {ref}")
    store.delete(ref)
    _rewire_executor()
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
    if device.vendor == "fake":
        return TestConnectionResponse(ok=True)
    creds = _require_creds()
    try:
        cred = creds.get(device.credential_ref)
    except KeyError as e:
        return TestConnectionResponse(ok=False, error=str(e))

    def _probe() -> None:
        # Loaded lazily via the executor helper so the heavy netmiko/paramiko
        # import stays off the sidecar startup path, and so tests can patch
        # `executor.ConnectHandler` the same way test_executor.py does.
        conn = executor_module._connect_handler()(
            device_type=device_type_for(device.vendor),
            host=device.mgmt_ip,
            port=device.mgmt_port,
            username=cred.username,
            password=cred.password,
            conn_timeout=DEFAULT_CONN_TIMEOUT,
            **({"secret": cred.enable_password} if cred.enable_password else {}),
        )
        conn.disconnect()

    try:
        # Same backstop pattern as the executor: netmiko's conn_timeout does
        # the real work; wait_for bounds the API response if it misbehaves.
        await asyncio.wait_for(asyncio.to_thread(_probe), TEST_CONNECTION_TIMEOUT)
    except asyncio.TimeoutError:
        return TestConnectionResponse(ok=False, error="connection test timed out")
    except Exception as e:
        return TestConnectionResponse(ok=False, error=str(e))
    return TestConnectionResponse(ok=True)


OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"


@app.post("/v1/chat/completions", dependencies=[Depends(_auth)])
async def chat_completions(request: Request) -> StreamingResponse:
    """LLM proxy so the renderer never holds the provider API key.

    The renderer's pi-ai client points its OpenAI baseURL at this route and
    sends the sidecar bearer token as its apiKey (validated by `_auth`). We
    strip that, inject the real OPENROUTER_API_KEY from our own environment,
    and stream the upstream response straight back.
    """
    api_key = _OPENROUTER_KEY
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="OpenRouter API key not set — add it in Models settings.",
        )

    body = await request.body()
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://opennetops.local",
        "X-Title": "OpenNetOps",
    }

    client = httpx.AsyncClient(timeout=httpx.Timeout(300.0, connect=30.0))
    try:
        upstream_req = client.build_request(
            "POST", OPENROUTER_CHAT_URL, content=body, headers=headers
        )
        upstream = await client.send(upstream_req, stream=True)
    except httpx.HTTPError as exc:
        await client.aclose()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not reach OpenRouter — check your network connection.",
        ) from exc

    async def relay():
        try:
            async for chunk in upstream.aiter_bytes():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        relay(),
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "application/json"),
    )


@app.post("/execute", dependencies=[Depends(_auth)], response_model=ExecuteResponse)
async def execute(req: ExecuteRequest) -> ExecuteResponse:
    executor = _require_executor()
    results = await executor.execute([b.model_dump() for b in req.batches])
    return ExecuteResponse(
        batches=[
            BatchResultPayload(
                device=r.device,
                mode=r.mode,
                ok=r.ok,
                error=r.error,
                results=[
                    CommandResultPayload(
                        command=c.command,
                        output=c.output,
                        truncated=c.truncated,
                        duration_ms=c.duration_ms,
                    )
                    for c in r.results
                ],
            )
            for r in results
        ]
    )


# ---- launcher ------------------------------------------------------------


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run() -> None:
    global _TOKEN
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=0, help="0 = pick a free port")
    parser.add_argument(
        "--token",
        default=os.environ.get("OPENNETOPS_TOKEN"),
        help="shared bearer token; auto-generated if absent",
    )
    args = parser.parse_args()

    _TOKEN = args.token or secrets.token_urlsafe(32)
    port = args.port or _pick_free_port()

    # Announce ourselves to the parent process on stdout, one JSON line.
    sys.stdout.write(json.dumps({"port": port, "token": _TOKEN}) + "\n")
    sys.stdout.flush()

    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")


if __name__ == "__main__":
    run()

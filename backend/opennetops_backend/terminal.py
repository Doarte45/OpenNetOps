"""Terminal sessions: the user's own command line on a Device (see
docs/adr/0002-terminal-sessions.md). Not Operations: nothing here asks for
Approval or writes the audit record; the app records the transcript when the
session closes.

A Simulated device's session is answered line by line by the Simulator, with
the session's state carried by the app between lines. A real Device's session
is a WebSocket (/terminal/ws) bridged to an SSH shell or a GNS3 console; see
terminal_ws.py.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from fastapi import APIRouter, FastAPI, HTTPException, WebSocket
from pydantic import BaseModel, Field

from .creds import CredentialStore
from .terminal_ws import serve
from .topology import TopologyStore
from .vendors import SIMULATED_VENDORS


class SimLineRequest(BaseModel):
    device: str
    line: str = Field(default="", max_length=4096)
    state: dict[str, Any] = Field(default_factory=dict)


class SimLineResponse(BaseModel):
    output: str
    prompt: str
    state: dict[str, Any]
    config: Optional[list[str]] = None
    closed: bool = False


def install(
    app: FastAPI,
    topology: TopologyStore,
    *,
    auth: Any,
    token: Callable[[], str],
    creds: Callable[[], Optional[CredentialStore]],
    busy: Callable[[str], bool],
) -> None:
    """Add the routes: the HTTP ones behind `auth` (the app's bearer-token
    check), the WebSocket, which checks `token` in its first message instead
    because a browser WebSocket can't send headers. `creds` is the unlocked
    Vault or None; `busy` says whether an Operation holds a Device."""
    router = APIRouter(prefix="/terminal")
    ws_router = APIRouter(prefix="/terminal")

    @ws_router.websocket("/ws")
    async def terminal_ws(websocket: WebSocket) -> None:
        await serve(websocket, topology, token, creds, busy)

    @router.post("/sim/line", response_model=SimLineResponse)
    def sim_line(req: SimLineRequest) -> SimLineResponse:
        try:
            device = topology.get(req.device)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0])) from e
        if not device.simulated or device.vendor not in SIMULATED_VENDORS:
            raise HTTPException(status_code=400, detail=f"{device.name} is not a Simulated device")
        from . import sim

        world = topology.sim_world()
        out = sim.run_line(world, device.name, req.state, req.line)
        if out.config is not None:
            topology.set_sim_config(device.name, out.config)
        return SimLineResponse(
            output=out.output, prompt=out.prompt, state=out.state, config=out.config, closed=out.closed
        )

    app.include_router(router, dependencies=[auth])
    app.include_router(ws_router)

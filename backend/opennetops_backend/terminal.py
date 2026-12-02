"""Terminal sessions: the user's own command line on a Device (see
docs/adr/0002-terminal-sessions.md). Not Operations: nothing here asks for
Approval or writes the audit record; the app records the transcript when the
session closes.

A Simulated device's session is answered line by line by the Simulator, with
the session's state carried by the app between lines.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import sim
from .topology import TopologyStore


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


def build_router(topology: TopologyStore) -> APIRouter:
    router = APIRouter(prefix="/terminal")

    @router.post("/sim/line", response_model=SimLineResponse)
    def sim_line(req: SimLineRequest) -> SimLineResponse:
        try:
            device = topology.get(req.device)
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e.args[0])) from e
        if not device.simulated or device.vendor not in sim.FRONT_ENDS:
            raise HTTPException(status_code=400, detail=f"{device.name} is not a Simulated device")
        world = sim.world_from_topology(topology.list(), topology.raw())
        out = sim.run_line(world, device.name, req.state, req.line)
        if out.config is not None:
            topology.set_sim_config(device.name, out.config)
        return SimLineResponse(
            output=out.output, prompt=out.prompt, state=out.state, config=out.config, closed=out.closed
        )

    return router

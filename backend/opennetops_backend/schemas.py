"""Pydantic request and response schemas for the sidecar HTTP API."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from .topology import TopologyWarning


class Batch(BaseModel):
    device: str
    mode: Literal["show", "config"] = "show"
    commands: list[str] = Field(min_length=1)
    # Per-batch override of the output line cap, for callers that parse the
    # output (a truncated JSON document is useless). Capped server-side.
    max_lines: Optional[int] = Field(default=None, ge=1, le=20000)


class ExecuteRequest(BaseModel):
    batches: list[Batch] = Field(min_length=1)


class CommandResultPayload(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    command: str
    output: str
    truncated: bool
    duration_ms: int
    sim_path: Optional[dict[str, Any]] = None


class BatchResultPayload(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    device: str
    mode: Literal["show", "config"]
    ok: bool
    error: Optional[str] = None
    results: list[CommandResultPayload] = []
    sim_config: Optional[list[str]] = None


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


class Gns3ConnectRequest(BaseModel):
    url: str = Field(min_length=1)
    username: Optional[str] = None
    password: Optional[str] = None


class Gns3Project(BaseModel):
    project_id: str
    name: str
    status: str


class Gns3ConnectResponse(BaseModel):
    url: str
    version: str
    projects: list[Gns3Project]


class Gns3ImportRequest(BaseModel):
    project_id: str
    # GNS3 template_id -> vendor the user picked earlier for that template.
    vendor_overrides: dict[str, str] = {}


class Gns3NodeStatus(BaseModel):
    node_id: str
    name: str
    status: Optional[str] = None


class Gns3NodeActionRequest(BaseModel):
    project_id: str
    # Omit node_ids to act on every node in the project.
    node_ids: Optional[list[str]] = None
    action: Literal["start", "stop", "reload"]


class Gns3NodeActionFailure(BaseModel):
    node_id: str
    error: str


class Gns3NodeActionResult(BaseModel):
    """Every node's status after the action, and the nodes it failed on."""

    nodes: list[Gns3NodeStatus]
    failures: list[Gns3NodeActionFailure] = []


class Gns3CreateNodeRequest(BaseModel):
    project_id: str
    template_id: str
    # GNS3 scene coordinates (top-left of the node's symbol).
    x: int
    y: int
    name: Optional[str] = None
    vendor_overrides: dict[str, str] = {}


class Gns3UpdateNodeRequest(BaseModel):
    project_id: str
    node_id: str
    name: Optional[str] = None
    x: Optional[int] = None
    y: Optional[int] = None


class Gns3DeleteNodeRequest(BaseModel):
    project_id: str
    node_id: str


class Gns3LinkEnd(BaseModel):
    node_id: str
    adapter_number: int
    port_number: int


class Gns3CreateLinkRequest(BaseModel):
    project_id: str
    a: Gns3LinkEnd
    b: Gns3LinkEnd


class Gns3DeleteLinkRequest(BaseModel):
    project_id: str
    link_id: str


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
    # May be empty: some lab images (Arista vEOS admin) log in with none.
    password: str = ""
    enable_password: Optional[str] = None


class CredentialUpdateRequest(BaseModel):
    # All optional: omitted = leave alone. `enable_password = ""` clears it.
    username: Optional[str] = None
    password: Optional[str] = None
    enable_password: Optional[str] = None
    clear_enable_password: bool = False

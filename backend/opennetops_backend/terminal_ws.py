"""The WebSocket behind a live Terminal session on a real Device.

Messages are JSON. The app opens with
  {"type": "open", "token", "device", "cols", "rows", "username"?, "password"?}
then sends {"type": "input", "data"}, {"type": "resize", "cols", "rows"} and,
on a console, {"type": "send_credential"}. The sidecar answers
  {"type": "connected"}, {"type": "output", "data"},
  {"type": "busy", "value"}   (console: an Operation holds the line),
  {"type": "notice", "message", "code"?},
  {"type": "error", "message", "code"} and closes. Error codes:
  "locked" (unlock the Vault), "needs_credential" (ask for a login),
  "refused" (the Device turned the login down), "unreachable", "invalid".
"""

from __future__ import annotations

import asyncio
import codecs
import re
import secrets
import threading
import time
from typing import Any, Callable, Optional

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field, ValidationError

from .creds import Credential, CredentialStore
from .terminal_lines import Line, LoginRefused, SshLine, TelnetLine, Unreachable
from .topology import Device, TopologyStore
from .vendors import VENDOR_TO_DEVICE_TYPE

OPEN_TIMEOUT = 10.0
BUSY_POLL = 0.4
PASSWORD_PROMPT = re.compile(r"password\s*:\s*$", re.I)
PASSWORD_WAIT = 15.0


class OpenMessage(BaseModel):
    token: str
    device: str
    cols: int = Field(default=80, ge=10, le=1000)
    rows: int = Field(default=24, ge=4, le=500)
    username: Optional[str] = None
    password: Optional[str] = None


class Refusal(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _credential(device: Device, msg: OpenMessage, creds: Callable[[], Optional[CredentialStore]]) -> Credential:
    """The login for an SSH session: the one typed in the app, else the
    Device's credential from the Vault."""
    if msg.username:
        return Credential(username=msg.username, password=msg.password or "")
    if not device.credential_ref:
        raise Refusal("needs_credential", f"{device.name} has no credential assigned")
    store = creds()
    if store is None:
        raise Refusal("locked", "the Vault is locked")
    try:
        return store.get(device.credential_ref)
    except KeyError:
        raise Refusal("needs_credential", f"credential {device.credential_ref!r} is not in the Vault") from None


def _open_line(device: Device, msg: OpenMessage, creds: Callable[[], Optional[CredentialStore]]) -> Line:
    if device.transport == "console":
        if not device.console_host or not device.console_port:
            raise Refusal("invalid", f"{device.name} has no console address")
        return TelnetLine(device.console_host, device.console_port)
    if not device.mgmt_ip:
        raise Refusal("invalid", f"{device.name} has no management IP")
    cred = _credential(device, msg, creds)
    return SshLine(device.mgmt_ip, device.mgmt_port or 22, cred.username, cred.password, msg.cols, msg.rows)


def _find_device(topology: TopologyStore, name: str) -> Device:
    """The Device by name. The Topology leaves out an SSH Device with no
    credential (the agent can't use it), but a Terminal session can: the
    user types the login. So fall back to its Node's own address."""
    try:
        return topology.get(name)
    except KeyError as e:
        missing = str(e.args[0])
    topo = topology.raw().get("topology") if isinstance(topology.raw(), dict) else None
    for node in (topo or {}).get("nodes") or []:
        netops = node.get("netops") if isinstance(node, dict) else None
        if not isinstance(netops, dict) or (node.get("name") or "").strip() != name:
            continue
        vendor = str(netops.get("vendor") or "")
        if vendor not in VENDOR_TO_DEVICE_TYPE or netops.get("simulated") or netops.get("transport") == "console":
            break
        try:
            port = int(netops.get("mgmt_port") or 22)
        except (TypeError, ValueError):
            port = 22
        return Device(name=name, vendor=vendor, mgmt_ip=str(netops.get("mgmt_ip") or "").strip(),
                      mgmt_port=port, credential_ref="")
    raise Refusal("invalid", missing)


async def _handshake(
    ws: WebSocket, topology: TopologyStore, token: Callable[[], str], creds: Callable[[], Optional[CredentialStore]]
) -> tuple[Device, Line]:
    raw = await asyncio.wait_for(ws.receive_json(), OPEN_TIMEOUT)
    try:
        msg = OpenMessage.model_validate(raw if isinstance(raw, dict) else {})
    except ValidationError as e:
        raise Refusal("invalid", "bad open message") from e
    if not secrets.compare_digest(msg.token.encode(), token().encode()):
        raise Refusal("unauthorized", "bad token")
    device = _find_device(topology, msg.device)
    if device.simulated:
        raise Refusal("invalid", f"{device.name} is simulated; use /terminal/sim/line")
    try:
        return device, await asyncio.to_thread(_open_line, device, msg, creds)
    except LoginRefused as e:
        raise Refusal("refused", str(e)) from e
    except Unreachable as e:
        raise Refusal("unreachable", str(e)) from e


async def serve(
    ws: WebSocket,
    topology: TopologyStore,
    token: Callable[[], str],
    creds: Callable[[], Optional[CredentialStore]],
    busy: Callable[[str], bool],
) -> None:
    await ws.accept()
    try:
        device, line = await _handshake(ws, topology, token, creds)
    except Refusal as e:
        await _send(ws, {"type": "error", "code": e.code, "message": str(e)})
        await ws.close(code=4401 if e.code == "unauthorized" else 1000)
        return
    except (asyncio.TimeoutError, WebSocketDisconnect, ValueError):
        await ws.close(code=1002)
        return
    session = _Bridge(ws, device, line, creds, busy)
    try:
        await session.run()
    finally:
        await asyncio.to_thread(line.close)


async def _send(ws: WebSocket, msg: dict[str, Any]) -> bool:
    try:
        await ws.send_json(msg)
        return True
    except (WebSocketDisconnect, RuntimeError):
        return False


class _Bridge:
    """Moves bytes between the line (in a reader thread) and the WebSocket
    until either side closes."""

    def __init__(
        self,
        ws: WebSocket,
        device: Device,
        line: Line,
        creds: Callable[[], Optional[CredentialStore]],
        busy: Callable[[str], bool],
    ) -> None:
        self.ws, self.device, self.line, self.creds, self.busy = ws, device, line, creds, busy
        self.out: asyncio.Queue[Optional[bytes]] = asyncio.Queue()
        self.decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        # Recent output, to spot the password prompt after "Send credential".
        self.tail = ""
        self.password: Optional[str] = None
        self.password_until = 0.0

    async def run(self) -> None:
        loop = asyncio.get_running_loop()

        def reader() -> None:
            while True:
                chunk = self.line.read()
                loop.call_soon_threadsafe(self.out.put_nowait, chunk or None)
                if not chunk:
                    return

        threading.Thread(target=reader, name=f"terminal-{self.device.name}", daemon=True).start()
        await _send(self.ws, {"type": "connected", "transport": self.device.transport})
        tasks = [asyncio.create_task(self._pump_out()), asyncio.create_task(self._pump_in())]
        if self.device.transport == "console":
            tasks.append(asyncio.create_task(self._watch_busy()))
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in pending:
            t.cancel()
        if any(t is tasks[0] for t in done):
            # The Device ended the session.
            await _send(self.ws, {"type": "closed"})
            try:
                await self.ws.close()
            except RuntimeError:
                pass

    async def _pump_out(self) -> None:
        while True:
            chunk = await self.out.get()
            if chunk is None:
                return
            # Coalesce any already-queued chunks up to 64 KiB into one WS frame
            # with zero added latency — dramatically cuts JSON/WS overhead during bursts.
            parts = [chunk]
            total = len(chunk)
            closed = False
            while total < 65536:
                try:
                    nxt = self.out.get_nowait()
                except asyncio.QueueEmpty:
                    break
                if nxt is None:
                    closed = True
                    break
                parts.append(nxt)
                total += len(nxt)
            raw = parts[0] if len(parts) == 1 else b"".join(parts)
            text = self.decoder.decode(raw)
            if text:
                if self.password is not None:
                    await self._maybe_send_password(text)
                if not await _send(self.ws, {"type": "output", "data": text}):
                    return
            if closed:
                return

    async def _pump_in(self) -> None:
        while True:
            try:
                msg = await self.ws.receive_json()
            except (WebSocketDisconnect, RuntimeError, ValueError):
                return
            kind = msg.get("type") if isinstance(msg, dict) else None
            if kind == "input" and isinstance(msg.get("data"), str):
                await asyncio.to_thread(self.line.write, msg["data"].encode("utf-8"))
            elif kind == "resize":
                try:
                    cols, rows = int(msg["cols"]), int(msg["rows"])
                except (KeyError, TypeError, ValueError):
                    pass
                else:
                    self.line.resize(cols, rows)
            elif kind == "send_credential":
                await self._send_credential()

    async def _send_credential(self) -> None:
        """Type the Device's credential at a console login: the username now,
        the password when the Device asks for it."""
        try:
            cred = _credential(self.device, OpenMessage(token="", device=self.device.name), self.creds)
        except Refusal as e:
            await _send(self.ws, {"type": "notice", "code": e.code, "message": str(e)})
            return
        self.tail = ""
        self.password, self.password_until = cred.password, time.monotonic() + PASSWORD_WAIT
        await asyncio.to_thread(self.line.write, f"{cred.username}\r".encode())

    async def _maybe_send_password(self, text: str) -> None:
        if time.monotonic() > self.password_until:
            self.password = None
            return
        self.tail = (self.tail + text)[-200:]
        if PASSWORD_PROMPT.search(self.tail):
            password, self.password = self.password, None
            await asyncio.to_thread(self.line.write, f"{password}\r".encode())

    async def _watch_busy(self) -> None:
        last = False
        while True:
            now = self.busy(self.device.name)
            if now != last:
                last = now
                if not await _send(self.ws, {"type": "busy", "value": now}):
                    return
            await asyncio.sleep(BUSY_POLL)

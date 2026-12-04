"""The connections behind a live Terminal session: an interactive SSH shell,
or the raw telnet stream of a GNS3 console. Both are blocking byte pipes;
terminal.py bridges them to the app's WebSocket from worker threads.

Unlike the executor (console.py), nothing here logs in or waits for a
prompt: the user sees exactly what the Device prints and types the rest.
"""

from __future__ import annotations

import socket
from typing import Optional, Protocol

CONNECT_TIMEOUT = 10.0


class LoginRefused(Exception):
    """The Device turned the credential down."""


class Unreachable(Exception):
    """Nothing answered at the Device's address."""


class Line(Protocol):
    def read(self) -> bytes:
        """Block for the next bytes; b"" once the line is closed."""
        ...

    def write(self, data: bytes) -> None: ...

    def resize(self, cols: int, rows: int) -> None: ...

    def close(self) -> None: ...


class SshLine:
    """An interactive shell over SSH, with a pseudo-terminal of the dock's size."""

    def __init__(self, host: str, port: int, username: str, password: str, cols: int, rows: int) -> None:
        import paramiko  # deferred like netmiko's: a slow import the sidecar may never need

        client = paramiko.SSHClient()
        # Lab devices are reinstalled all the time; netmiko accepts new host
        # keys the same way.
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            client.connect(
                host,
                port=port,
                username=username,
                password=password,
                timeout=CONNECT_TIMEOUT,
                auth_timeout=CONNECT_TIMEOUT,
                banner_timeout=CONNECT_TIMEOUT + 5,
                look_for_keys=False,
                allow_agent=False,
            )
        except paramiko.AuthenticationException as e:
            client.close()
            raise LoginRefused(f"{username}@{host} was refused: {e}") from e
        except (OSError, paramiko.SSHException) as e:
            client.close()
            raise Unreachable(f"couldn't reach {host}:{port}: {e}") from e
        self._client = client
        self._chan = client.invoke_shell(term="xterm-256color", width=cols, height=rows)

    def read(self) -> bytes:
        try:
            return self._chan.recv(65536)
        except OSError:
            return b""

    def write(self, data: bytes) -> None:
        self._chan.sendall(data)

    def resize(self, cols: int, rows: int) -> None:
        self._chan.resize_pty(width=cols, height=rows)

    def close(self) -> None:
        self._chan.close()
        self._client.close()


# Telnet (RFC 854) bytes this file deals with.
IAC, DONT, DO, WONT, WILL, SB, SE = 255, 254, 253, 252, 251, 250, 240
ECHO, SGA = 1, 3


class TelnetLine:
    """A GNS3 console: raw telnet to the node's serial port. The console
    server opens with option negotiation; this agrees to it echoing and to
    no go-ahead (a character-at-a-time terminal), refuses everything else,
    and passes the rest through."""

    def __init__(self, host: str, port: int) -> None:
        try:
            self._sock = socket.create_connection((host, port), timeout=CONNECT_TIMEOUT)
        except OSError as e:
            raise Unreachable(f"couldn't reach the console at {host}:{port}: {e}") from e
        self._sock.settimeout(None)
        try:
            self._sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        self._filter = TelnetFilter()

    def read(self) -> bytes:
        while True:
            try:
                raw = self._sock.recv(65536)
            except OSError:
                return b""
            if not raw:
                return b""
            data, reply = self._filter.feed(raw)
            if reply:
                self._sock.sendall(reply)
            if data:
                return data

    def write(self, data: bytes) -> None:
        self._sock.sendall(data.replace(bytes([IAC]), bytes([IAC, IAC])))

    def resize(self, cols: int, rows: int) -> None:
        pass  # a serial console has no window size

    def close(self) -> None:
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._sock.close()


class TelnetFilter:
    """Splits a telnet stream into data and the replies its negotiation
    needs. Keeps its place across reads, since a command can be split."""

    def __init__(self) -> None:
        self._state = "data"
        self._verb: Optional[int] = None

    def feed(self, raw: bytes) -> tuple[bytes, bytes]:
        if self._state == "data" and IAC not in raw:
            return raw, b""
        data, reply = bytearray(), bytearray()
        for b in raw:
            if self._state == "data":
                if b == IAC:
                    self._state = "iac"
                else:
                    data.append(b)
            elif self._state == "iac":
                if b == IAC:
                    data.append(IAC)
                    self._state = "data"
                elif b in (DO, DONT, WILL, WONT):
                    self._verb, self._state = b, "option"
                elif b == SB:
                    self._state = "sb"
                else:
                    self._state = "data"  # NOP, GA, ...
            elif self._state == "option":
                reply += self._answer(self._verb, b)
                self._state = "data"
            elif self._state == "sb":
                if b == IAC:
                    self._state = "sb-iac"
            elif self._state == "sb-iac":
                self._state = "data" if b == SE else "sb"
        return bytes(data), bytes(reply)

    @staticmethod
    def _answer(verb: Optional[int], option: int) -> bytes:
        if verb == WILL:
            return bytes([IAC, DO if option in (ECHO, SGA) else DONT, option])
        if verb == DO:
            return bytes([IAC, WILL if option == SGA else WONT, option])
        return b""  # WONT / DONT need no answer

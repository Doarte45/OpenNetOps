"""Freeze the sidecar with PyInstaller and smoke-test the result.

Run from anywhere with the backend venv's python:
    backend/.venv/Scripts/python backend/packaging/build_sidecar.py

Output: backend/dist/opennetops-backend/ (consumed by app/electron-builder.yml).
"""

import json
import queue
import subprocess
import sys
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent
DIST = BACKEND / "dist"
EXE = DIST / "opennetops-backend" / (
    "opennetops-backend.exe" if sys.platform == "win32" else "opennetops-backend"
)
# A frozen one-folder build unpacks nothing, but a cold start on a slow CI
# disk (or antivirus scanning the exe) can still take a while.
ANNOUNCE_TIMEOUT = 60  # seconds
SELF_TEST_TIMEOUT = 120  # seconds


def build() -> None:
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            str(HERE / "opennetops-backend.spec"),
            "--noconfirm",
            "--clean",
            "--distpath",
            str(DIST),
            "--workpath",
            str(BACKEND / "build"),
        ],
        cwd=HERE,
        check=True,
    )


def _readline(stream, timeout: float) -> str:
    """readline() with a timeout. A thread, because select() doesn't work on
    Windows pipes."""
    lines: queue.Queue[str] = queue.Queue()
    threading.Thread(target=lambda: lines.put(stream.readline()), daemon=True).start()
    try:
        return lines.get(timeout=timeout)
    except queue.Empty:
        raise RuntimeError(f"sidecar did not announce within {timeout}s") from None


def smoke_test() -> None:
    """Start the frozen exe, read its announce line, then check netmiko loads."""
    # stderr is inherited, not piped: nobody would drain a pipe, and a chatty
    # sidecar filling it would block (and hang this script).
    proc = subprocess.Popen(
        [str(EXE), "--port", "0"], stdout=subprocess.PIPE, stderr=None, text=True
    )
    try:
        line = _readline(proc.stdout, ANNOUNCE_TIMEOUT)
        if not line:
            try:
                code = proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                code = None
            raise RuntimeError(f"sidecar closed stdout before announcing (code={code})")
        info = json.loads(line)
        assert info["port"] and info["token"] and info["control_token"], (
            "announce line missing port/token/control_token"
        )
    finally:
        proc.kill()
        proc.wait()
    print(f"smoke test ok: sidecar announced on port {info['port']}")
    # The announce alone doesn't prove netmiko's driver tree was collected.
    subprocess.run([str(EXE), "--self-test"], check=True, timeout=SELF_TEST_TIMEOUT)


if __name__ == "__main__":
    build()
    smoke_test()

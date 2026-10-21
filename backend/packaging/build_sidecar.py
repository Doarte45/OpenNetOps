"""Freeze the sidecar with PyInstaller and smoke-test the result.

Run from anywhere with the backend venv's python:
    backend/.venv/Scripts/python backend/packaging/build_sidecar.py

Output: backend/dist/opennetops-backend/ (consumed by app/electron-builder.yml).
"""

import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent
DIST = BACKEND / "dist"
EXE = DIST / "opennetops-backend" / (
    "opennetops-backend.exe" if sys.platform == "win32" else "opennetops-backend"
)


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


def smoke_test() -> None:
    """Start the frozen exe, read its announce line, then check netmiko loads."""
    proc = subprocess.Popen(
        [str(EXE), "--port", "0"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    try:
        line = proc.stdout.readline()
        info = json.loads(line)
        assert info["port"] and info["token"], line
    finally:
        proc.kill()
        proc.wait()
    print(f"smoke test ok: sidecar announced on port {info['port']}")
    # The announce alone doesn't prove netmiko's driver tree was collected.
    subprocess.run([str(EXE), "--self-test"], check=True)


if __name__ == "__main__":
    build()
    smoke_test()

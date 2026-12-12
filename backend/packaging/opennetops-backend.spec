# PyInstaller spec for the packaged sidecar.
#
# Build with `python packaging/build_sidecar.py` (from backend/, using the
# venv). Produces a one-folder build at backend/dist/opennetops-backend/,
# which electron-builder copies to <resources>/backend.
#
# One-folder (not one-file) on purpose: one-file unpacks to %TEMP% on every
# launch, which is slow and trips antivirus heuristics far more often.

from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

datas, binaries, hiddenimports = [], [], []

# netmiko picks its driver class by vendor string at runtime, and
# ntc_templates/textfsm ship data files PyInstaller can't see statically.
for pkg in ("netmiko", "ntc_templates", "textfsm", "paramiko"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

# uvicorn resolves its loop/protocol implementations by string name; its
# WebSocket protocol (Terminal sessions) needs the websockets package.
hiddenimports += collect_submodules("uvicorn")
hiddenimports += collect_submodules("websockets")
hiddenimports += collect_submodules("opennetops_backend")
# The Simulator's VyOS grammar is JSON read at runtime (sim/vyos_grammar).
datas += collect_data_files(
    "opennetops_backend",
    includes=["**/*.json", "sim/vyos_grammar/COPYING", "sim/vyos_grammar/NOTICE.md"],
)

a = Analysis(
    ["entry.py"],
    pathex=[".."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "pytest", "ruff"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="opennetops-backend",
    console=True,  # stdout carries the port/token announce line
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="opennetops-backend", upx=False)

#!/usr/bin/env bash
# Regenerate backend/requirements.lock from backend/pyproject.toml.
#
# Run this after changing any dependency in backend/pyproject.toml; the
# lockfile check in scripts/check.sh fails until you do. It installs a pinned
# uv into a throwaway venv, so it needs nothing beyond python3 >= 3.11.
#
# The lock is a plain pip requirements file (install with
# `pip install -r requirements.lock`), resolved "universally": packages that
# only apply to some platforms (uvloop, colorama, pywin32-ctypes, ...) carry
# environment markers, so the one file serves Linux and Windows builds alike.
#
#   scripts/lock-python.sh             re-resolve, keeping existing pins where possible
#   scripts/lock-python.sh --upgrade   move everything to the newest allowed versions
set -euo pipefail

UV_VERSION=0.13.8
# Cooldown: only releases at least this old are eligible, so a freshly
# published (possibly broken or compromised) version never lands in the lock.
COOLDOWN_DAYS=14

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON="${PYTHON:-python3}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
"$PYTHON" -m venv "$TMP/venv"
"$TMP/venv/bin/python" -m pip install --quiet --disable-pip-version-check "uv==$UV_VERSION"

CUTOFF="$("$PYTHON" -c "import datetime as d; print((d.datetime.now(d.UTC) - d.timedelta(days=$COOLDOWN_DAYS)).strftime('%Y-%m-%dT00:00:00Z'))")"
REQUIRES_PYTHON="$("$PYTHON" -c "import tomllib; print(tomllib.load(open('$ROOT/backend/pyproject.toml','rb'))['project']['requires-python'].removeprefix('>='))")"

cd "$ROOT/backend"
UV_CUSTOM_COMPILE_COMMAND="scripts/lock-python.sh" "$TMP/venv/bin/uv" pip compile \
  --quiet --universal --python-version "$REQUIRES_PYTHON" \
  --extra dev --extra package \
  --exclude-newer "$CUTOFF" \
  --no-cache \
  "$@" \
  --output-file requirements.lock pyproject.toml

"$PYTHON" "$ROOT/scripts/py_lock_check.py" --stamp
echo "Wrote backend/requirements.lock (releases before $CUTOFF)"

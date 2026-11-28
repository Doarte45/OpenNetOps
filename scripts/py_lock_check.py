"""Check that backend/requirements.lock matches backend/pyproject.toml.

The lock carries a hash of the dependency declarations it was resolved from
(requires-python, dependencies, optional-dependencies). If pyproject.toml's
declarations change without re-running scripts/lock-python.sh, the hash no
longer matches and the check fails. Runs offline in milliseconds.

    python scripts/py_lock_check.py           check (exit 1 on mismatch)
    python scripts/py_lock_check.py --stamp   write the current hash into the lock
"""

import hashlib
import json
import pathlib
import re
import sys
import tomllib

BACKEND = pathlib.Path(__file__).resolve().parent.parent / "backend"
LOCK = BACKEND / "requirements.lock"
MARK = "# input-hash: "


def input_hash() -> str:
    project = tomllib.loads((BACKEND / "pyproject.toml").read_text())["project"]
    declared = {
        "requires-python": project.get("requires-python"),
        "dependencies": sorted(project.get("dependencies", [])),
        "optional-dependencies": {
            k: sorted(v) for k, v in project.get("optional-dependencies", {}).items()
        },
    }
    return hashlib.sha256(json.dumps(declared, sort_keys=True).encode()).hexdigest()


def main() -> int:
    if not LOCK.exists():
        print("backend/requirements.lock is missing; run scripts/lock-python.sh")
        return 1
    text = LOCK.read_text()
    current = input_hash()
    if "--stamp" in sys.argv:
        text = re.sub(rf"^{re.escape(MARK)}.*\n", "", text, flags=re.M)
        LOCK.write_text(text.rstrip("\n") + f"\n{MARK}{current}\n")
        return 0
    found = re.search(rf"^{re.escape(MARK)}(\w+)$", text, flags=re.M)
    if not found or found.group(1) != current:
        print("backend/requirements.lock is out of date with backend/pyproject.toml.")
        print("Run scripts/lock-python.sh and commit the updated lock.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

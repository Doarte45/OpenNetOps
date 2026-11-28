#!/usr/bin/env bash
# The single definition of "passing" for this repo. Git hooks, agent hooks and
# humans all run this script; if it passes, the change may land.
#
#   scripts/check.sh          full check (pre-push, before finishing work)
#   scripts/check.sh --fast   quick subset for pre-commit / agent Stop hook
#
# Works from any cwd and from any git worktree. Every step runs even if an
# earlier one fails; the summary at the end names the failed steps and the
# script exits non-zero if any failed.
#
# Python: uses $OPENNETOPS_PYTHON if set, else backend/.venv in this checkout,
# else backend/.venv in the main checkout (so fresh worktrees work). The
# backend package is put on PYTHONPATH so the code under test is always this
# checkout's, whichever venv is used.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/app"
BACKEND="$ROOT/backend"

MODE=full
for arg in "$@"; do
  case "$arg" in
    --fast) MODE=fast ;;
    --full) MODE=full ;;
    -h|--help) sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "check.sh: unknown argument: $arg" >&2; exit 64 ;;
  esac
done

if [[ -t 1 ]]; then RED=$'\e[31m'; GREEN=$'\e[32m'; YELLOW=$'\e[33m'; BOLD=$'\e[1m'; RESET=$'\e[0m'
else RED=; GREEN=; YELLOW=; BOLD=; RESET=; fi

FAILED=()
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT

# step <name> <command...> — run a command, show a one-line result, and dump
# its output only when it fails.
step() {
  local name="$1"; shift
  local start=$SECONDS
  if ( "$@" ) >"$LOG" 2>&1; then
    printf '%s✓%s %s %s(%ss)%s\n' "$GREEN" "$RESET" "$name" "$YELLOW" "$((SECONDS - start))" "$RESET"
    # Surface non-blocking notices (lines starting with NOTE:/WARNING:).
    grep -E '^(NOTE|WARNING):' "$LOG" | sed 's/^/    /' || true
  else
    printf '%s✗ %s%s %s(%ss)%s\n' "$RED$BOLD" "$name" "$RESET" "$YELLOW" "$((SECONDS - start))" "$RESET"
    sed 's/^/    /' "$LOG"
    FAILED+=("$name")
  fi
}

# --- tool discovery ---------------------------------------------------------

find_python() {
  if [[ -n "${OPENNETOPS_PYTHON:-}" ]]; then echo "$OPENNETOPS_PYTHON"; return; fi
  local main
  main="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
  main="${main%/.git}"
  local dir
  for dir in "$BACKEND" "$main/backend"; do
    for py in "$dir/.venv/bin/python" "$dir/.venv/Scripts/python.exe"; do
      [[ -x "$py" ]] && { echo "$py"; return; }
    done
  done
}
PY="$(find_python)"

need_python() {
  if [[ -z "$PY" ]]; then
    echo "No backend venv found. Create one:"
    echo "  cd backend && python -m venv .venv && .venv/bin/python -m pip install -r requirements.lock && .venv/bin/python -m pip install --no-deps -e ."
    echo "or set OPENNETOPS_PYTHON to a Python with the backend's dev dependencies."
    return 1
  fi
}

need_app_modules() {
  [[ -d "$APP/node_modules" ]] || { echo "app/node_modules missing: run 'npm ci' in app/"; return 1; }
}

# --- steps -------------------------------------------------------------------

app_typecheck() { need_app_modules && cd "$APP" && npm run --silent typecheck; }
app_test()      { need_app_modules && cd "$APP" && npm test --silent; }
app_lint_all()  { need_app_modules && cd "$APP" && node "$ROOT/tools/quality/run.mjs" eslint .; }

# Fast mode lints only TS files changed vs HEAD (staged, unstaged or
# untracked), as they are in the working tree. Changing the lint config or
# baseline lints everything.
app_lint_changed() {
  need_app_modules || return 1
  cd "$ROOT" || return 1
  local changed
  changed="$( { git diff --name-only HEAD -- app; git ls-files --others --exclude-standard -- app; } | sort -u)"
  if grep -qE '^(app/eslint|tools/quality/)' <<<"$changed"; then app_lint_all; return; fi
  local files=()
  while IFS= read -r f; do
    [[ -f "$ROOT/$f" && "$f" =~ ^app/(src|electron)/.*\.tsx?$ ]] && files+=("${f#app/}")
  done <<<"$changed"
  if ((${#files[@]} == 0)); then echo "NOTE: no changed TypeScript files to lint"; return 0; fi
  cd "$APP" && node "$ROOT/tools/quality/run.mjs" eslint --no-warn-ignored -- "${files[@]}"
}

app_deps()      { need_app_modules && cd "$APP" && node "$ROOT/tools/quality/deps.mjs"; }
size_budget()   { node "$ROOT/scripts/size-budget.mjs"; }
py_lock()       { "${PY:-python3}" "$ROOT/scripts/py_lock_check.py"; }
py_ruff()       { need_python && cd "$BACKEND" && "$PY" -m ruff check --no-cache --quiet .; }
py_test()       { need_python && cd "$ROOT" && PYTHONPATH="$BACKEND${PYTHONPATH:+:$PYTHONPATH}" "$PY" -m pytest -q -p no:cacheprovider; }

echo "${BOLD}check.sh ($MODE)${RESET} in $ROOT"
TOTAL_START=$SECONDS

step "app: typecheck" app_typecheck
if [[ $MODE == fast ]]; then step "app: eslint (changed files)" app_lint_changed
else step "app: eslint" app_lint_all; fi
step "file size budget" size_budget
step "backend: lockfile in sync" py_lock
step "backend: ruff" py_ruff
if [[ $MODE == full ]]; then
  step "app: import boundaries" app_deps
  step "app: vitest" app_test
  step "backend: pytest" py_test
fi

echo
if ((${#FAILED[@]})); then
  echo "${RED}${BOLD}FAILED${RESET} ($((SECONDS - TOTAL_START))s): ${FAILED[*]}"
  echo "Fix the failures above; do not bypass hooks (--no-verify)."
  exit 1
fi
echo "${GREEN}${BOLD}All checks passed${RESET} ($((SECONDS - TOTAL_START))s, $MODE)"

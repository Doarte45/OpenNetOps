#!/usr/bin/env bash
# The single definition of "passing" for this repo. Git hooks, agent hooks and
# humans all run this script; if it passes, the change may land.
#
#   scripts/check.sh          full check (pre-push, before finishing work)
#   scripts/check.sh --fast   quick subset for pre-commit / agent Stop hook
#   scripts/check.sh --repo   only the checks that apply to any file
#                             (forbidden files, secret scan); CI runs this
#                             for docs- or site-only changes
#
# Works from any cwd and from any git worktree. Every step runs even if an
# earlier one fails; the summary at the end names the failed steps and the
# script exits non-zero if any failed.
#
# Python runs through uv against backend/uv.lock (`uv run --locked`), which
# keeps the checkout's venv in sync with the lock. If backend/.venv is a
# symlink (a venv shared with another checkout), the check uses its own
# backend/.venv-check instead, so it never rewrites the shared one.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/app"
BACKEND="$ROOT/backend"
SITE="$ROOT/site"

MODE=full
for arg in "$@"; do
  case "$arg" in
    --fast) MODE=fast ;;
    --full) MODE=full ;;
    --repo) MODE=repo ;;
    -h|--help) sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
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

if [[ -L "$BACKEND/.venv" ]]; then export UV_PROJECT_ENVIRONMENT="$BACKEND/.venv-check"; fi

need_uv() {
  command -v uv >/dev/null && return 0
  echo "uv is not installed. Install it (e.g. 'pipx install uv' or see https://docs.astral.sh/uv/) and re-run."
  return 1
}

# uvpy <args...>: run a command in the backend's locked environment.
uvpy() { need_uv && uv run --directory "$BACKEND" --locked --all-extras --quiet "$@"; }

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

# Files that must never be committed: logs, Vault files, env files, and
# anything over 1 MB. Fast mode checks what is staged; full mode checks every
# tracked file. Sizes are read from the index, so they match what gets committed.
MAX_FILE_BYTES=$((1024 * 1024))
FORBIDDEN_RE='(\.log|\.enc|(^|/)\.env(\.[^/]*)?)$'
committed_files() {
  if [[ $MODE == fast ]]; then git -C "$ROOT" diff --cached --name-only --diff-filter=ACMR -z
  else git -C "$ROOT" ls-files -z; fi
}
forbidden_files() {
  local f size bad=0
  while IFS= read -r -d '' f; do
    if [[ $f =~ $FORBIDDEN_RE && $f != *.env.example ]]; then
      echo "$f: logs, Vault (.enc) and .env files must not be committed"; bad=1
    elif size="$(git -C "$ROOT" cat-file -s ":$f" 2>/dev/null)" && ((size > MAX_FILE_BYTES)); then
      echo "$f: $((size / 1024)) KB is over the 1 MB limit for committed files"; bad=1
    fi
  done < <(committed_files)
  ((bad == 0)) || echo "Unstage these (git rm --cached <file>) and add them to .gitignore if they are local files."
  return "$bad"
}

# Secret scan. Fast mode scans the staged diff; full mode scans the working
# tree (gitleaks skips .gitignore'd files). CI installs gitleaks, so a machine
# without it only skips the step here. Placeholder tokens: .gitleaks.toml.
secrets() {
  if ! command -v gitleaks >/dev/null; then
    echo "NOTE: gitleaks is not installed, so the secret scan was skipped (CI runs it). See CONTRIBUTING.md."
    return 0
  fi
  cd "$ROOT" || return 1
  if [[ $MODE == fast ]]; then gitleaks git --pre-commit --staged --redact --no-banner --verbose .
  else gitleaks dir --redact --no-banner --verbose .; fi
}

app_deps()      { need_app_modules && cd "$APP" && node "$ROOT/tools/quality/deps.mjs"; }
size_budget()   { node "$ROOT/scripts/size-budget.mjs"; }
# The project site (site/) builds only in full mode, and only when it or what
# it takes from app/ (the renderer and web demo, the icon, the example
# Topology) differs from origin/main. Without origin/main it always builds.
# CI sets CHECK_SKIP_SITE=1: the site has its own job there (ci.yml), and
# scripts/ci-changes.sh's SITE_RE must match SITE_INPUTS_RE.
SITE_INPUTS_RE='^(site/|app/src/|app/demo/|app/vite\.demo\.config\.ts|app/package(-lock)?\.json|app/build/icon\.png|samples/)'
site_changed() {
  local base
  base="$(git -C "$ROOT" merge-base HEAD origin/main 2>/dev/null)" || return 0
  # Collect first: piping into grep -q makes git die of SIGPIPE, and pipefail
  # would read that as "no match".
  local files
  files="$(git -C "$ROOT" diff --name-only "$base"; git -C "$ROOT" ls-files --others --exclude-standard)"
  grep -qE "$SITE_INPUTS_RE" <<<"$files"
}
site_check() {
  if [[ ${CHECK_SKIP_SITE:-} == 1 ]]; then echo "NOTE: CHECK_SKIP_SITE=1, so the site build was skipped (CI builds it in its own site job)"; return 0; fi
  if ! site_changed; then echo "NOTE: site/ and its app inputs are unchanged, so the site build was skipped"; return 0; fi
  [[ -d "$SITE/node_modules" ]] || { echo "site/node_modules missing: run 'npm ci' in site/"; return 1; }
  cd "$SITE" && npm run --silent check && npm run --silent build
}

py_lock()       { need_uv && uv lock --check --directory "$BACKEND" --quiet || { echo "backend/uv.lock is out of date with backend/pyproject.toml: run 'uv lock' in backend/ and commit it."; return 1; }; }
py_ruff()       { uvpy ruff check --no-cache --quiet .; }
py_test()       { uvpy python -m pytest -q -p no:cacheprovider; }

echo "${BOLD}check.sh ($MODE)${RESET} in $ROOT"
TOTAL_START=$SECONDS

step "no forbidden files" forbidden_files
step "secret scan" secrets
if [[ $MODE != repo ]]; then
  step "app: typecheck" app_typecheck
  if [[ $MODE == fast ]]; then step "app: eslint (changed files)" app_lint_changed
  else step "app: eslint" app_lint_all; fi
  step "file size budget" size_budget
  step "backend: lockfile in sync" py_lock
  step "backend: ruff" py_ruff
fi
if [[ $MODE == full ]]; then
  step "app: import boundaries" app_deps
  step "app: vitest" app_test
  step "backend: pytest" py_test
  step "site: astro check + build" site_check
fi

echo
if ((${#FAILED[@]})); then
  echo "${RED}${BOLD}FAILED${RESET} ($((SECONDS - TOTAL_START))s): ${FAILED[*]}"
  echo "Fix the failures above; do not bypass hooks (--no-verify)."
  exit 1
fi
echo "${GREEN}${BOLD}All checks passed${RESET} ($((SECONDS - TOTAL_START))s, $MODE)"

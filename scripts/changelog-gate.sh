#!/usr/bin/env bash
# Reads a pull request's changed paths (one per line) on stdin and fails when
# shipped code changed but CHANGELOG.md didn't. changelog.yml runs it; run it
# yourself before opening a pull request:
#
#   git diff --name-only origin/main... | scripts/changelog-gate.sh
#
# Shipped code is what users run: app/src, app/electron and the backend
# package. Tests, lockfiles, config, baselines, scripts and docs don't count.
# A change users won't notice opts out with the no-changelog label, which
# changelog.yml checks before calling this.
set -euo pipefail

SHIPPED_RE='^(app/src/|app/electron/|backend/opennetops_backend/)'
TEST_RE='(/__snapshots__/|\.test\.[cm]?[jt]sx?$|/tests?/|/test_[^/]*\.py$|_test\.py$)'

shipped=()
changelog=0
while IFS= read -r path; do
  [[ -n $path ]] || continue
  [[ $path == CHANGELOG.md ]] && changelog=1
  [[ $path =~ $SHIPPED_RE && ! $path =~ $TEST_RE ]] && shipped+=("$path")
done

if ((${#shipped[@]} == 0)); then
  echo "No shipped code changed; no changelog entry needed."
elif ((changelog)); then
  echo "CHANGELOG.md updated."
else
  echo "Shipped code changed but CHANGELOG.md didn't:"
  printf '  %s\n' "${shipped[@]:0:10}"
  ((${#shipped[@]} > 10)) && echo "  ... and $((${#shipped[@]} - 10)) more"
  echo
  echo "Add a line under '## [Unreleased]' in CHANGELOG.md for what users will notice."
  echo "If users won't notice this change (a refactor, tests, internal tooling), add the"
  echo "no-changelog label to the pull request instead."
  exit 1
fi

#!/usr/bin/env bash
# Prepare a release: stamp CHANGELOG.md and bump every version field.
#
#   scripts/release.sh 0.1.0-alpha.2
#
# Turns "## [Unreleased]" into "## [<version>] - <today>" under a fresh empty
# Unreleased heading, and sets the version in app/package.json (+ lockfile) and
# backend/pyproject.toml (+ uv.lock; Python spells 0.1.0-alpha.2 as 0.1.0a2).
# It edits files only: commit them in a release PR, squash-merge it, then tag
# the merge commit (see RELEASING.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHANGELOG="$ROOT/CHANGELOG.md"

die() { echo "release.sh: $*" >&2; exit 1; }

[[ $# -eq 1 ]] || die "usage: scripts/release.sh <version>  (e.g. 0.1.0-alpha.2)"
VERSION="${1#v}"

# SemVer with an optional alpha/beta pre-release, which also maps to PEP 440.
# No -rc.N: the app updater never moves an rc build on to the next stable
# release (see RELEASING.md).
[[ "$VERSION" =~ ^([0-9]+\.[0-9]+\.[0-9]+)(-(alpha|beta)\.([0-9]+))?$ ]] \
  || die "'$VERSION' is not X.Y.Z or X.Y.Z-(alpha|beta).N"
PY_VERSION="${BASH_REMATCH[1]}"
case "${BASH_REMATCH[3]}" in
  alpha) PY_VERSION+="a${BASH_REMATCH[4]}" ;;
  beta)  PY_VERSION+="b${BASH_REMATCH[4]}" ;;
esac

[[ -z "$(git -C "$ROOT" status --porcelain)" ]] || die "working tree is not clean"
git -C "$ROOT" rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null \
  && die "tag v$VERSION already exists"
grep -qF "## [$VERSION]" "$CHANGELOG" && die "CHANGELOG.md already has a [$VERSION] section"
grep -qx '## \[Unreleased\]' "$CHANGELOG" || die "CHANGELOG.md has no '## [Unreleased]' heading"

# Lines between "## [Unreleased]" and the next "## [" heading must say something.
NOTES="$(awk '/^## \[/ { if (on) exit; on = ($0 == "## [Unreleased]"); next } on' "$CHANGELOG")"
grep -q '[^[:space:]]' <<<"$NOTES" || die "nothing under '## [Unreleased]' in CHANGELOG.md"

TODAY="$(date +%Y-%m-%d)"
awk -v v="$VERSION" -v d="$TODAY" '
  $0 == "## [Unreleased]" && !done { print; print ""; print "## [" v "] - " d; done = 1; next }
  { print }' "$CHANGELOG" > "$CHANGELOG.tmp" && mv "$CHANGELOG.tmp" "$CHANGELOG"

(cd "$ROOT/app" && npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null)

sed -i.bak -E "0,/^version = \".*\"$/s//version = \"$PY_VERSION\"/" "$ROOT/backend/pyproject.toml"
rm -f "$ROOT/backend/pyproject.toml.bak"
(cd "$ROOT/backend" && uv lock --quiet)

echo "Prepared $VERSION (Python: $PY_VERSION). Changed:"
git -C "$ROOT" status --short
cat <<NEXT

Next:
  1. Review CHANGELOG.md, then commit on a branch and open a PR titled "Release v$VERSION".
  2. Squash-merge it once CI passes.
  3. Tag the merge commit and push the tag (this builds a draft release):
       git switch main && git pull
       git tag -a v$VERSION -m "v$VERSION" && git push origin v$VERSION
  4. Smoke-test the draft's builds, then publish it on GitHub. Publishing is
     what offers the update to every install.
NEXT

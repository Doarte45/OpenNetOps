#!/usr/bin/env bash
# Reads changed paths (one per line) on stdin and prints which CI scopes they
# touch, as GITHUB_OUTPUT lines:
#
#   app=true|false    anything that isn't docs or the project site
#   site=true|false   site/ or what it takes from app/
#
# ci.yml runs the app checks only when app=true. An empty list counts as
# app=true, so a change CI can't classify gets the full checks.
#
#   git diff --name-only main... | scripts/ci-changes.sh
set -euo pipefail

# Paths that never affect the app or backend: docs, repo metadata, the
# project site, and the workflows that don't run app code. Everything else,
# including ci.yml itself, counts as app.
NOT_APP_RE='(\.md$|^LICENSE$|^docs/|^site/|^\.github/ISSUE_TEMPLATE/|^\.github/dependabot\.yml$|^renovate\.json$|^\.github/workflows/(claude(-review)?|changelog)\.yml$)'

# What the project site builds from: its own folder plus the theme tokens,
# Device symbols and icon it takes from app/.
SITE_RE='^(site/|app/src/theme/|app/src/assets/symbols/|app/src/editor/symbols\.ts|app/build/icon\.png)'

app=false
site=false
seen=0
while IFS= read -r path; do
  [[ -n $path ]] || continue
  seen=1
  [[ $path =~ $NOT_APP_RE ]] || app=true
  [[ $path =~ $SITE_RE ]] && site=true
done
((seen)) || app=true

echo "app=$app"
echo "site=$site"

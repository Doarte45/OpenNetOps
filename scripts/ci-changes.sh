#!/usr/bin/env bash
# Reads changed paths (one per line) on stdin and prints which CI scopes they
# touch, as GITHUB_OUTPUT lines:
#
#   app=true|false    anything that isn't docs or the project site
#   site=true|false   site/ or what it takes from app/
#
# ci.yml runs the app checks only when app=true, and the site job only when
# site=true. An empty list counts as both, so a change CI can't classify gets
# every check.
#
#   git diff --name-only main... | scripts/ci-changes.sh
set -euo pipefail

# Paths that never affect the app or backend: docs, repo metadata, the
# project site, and the workflows that don't run app code. Everything else,
# including ci.yml itself, counts as app.
NOT_APP_RE='(\.md$|^LICENSE$|^docs/|^site/|^\.github/ISSUE_TEMPLATE/|^\.github/dependabot\.yml$|^renovate\.json$|^\.github/workflows/(claude(-review)?|changelog)\.yml$)'

# What the project site builds from: its own folder, the app's renderer and
# web demo (the hero's "Try it live"), the icon and the example Topology.
# scripts/check.sh's SITE_INPUTS_RE must match.
SITE_RE='^(site/|app/src/|app/demo/|app/vite\.demo\.config\.ts|app/package(-lock)?\.json|app/build/icon\.png|samples/)'

app=false
site=false
seen=0
while IFS= read -r path; do
  [[ -n $path ]] || continue
  seen=1
  [[ $path =~ $NOT_APP_RE ]] || app=true
  [[ $path =~ $SITE_RE ]] && site=true
done
((seen)) || { app=true; site=true; }

echo "app=$app"
echo "site=$site"

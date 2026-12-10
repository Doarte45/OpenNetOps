#!/usr/bin/env bash
# Publish images for a pull request's description and print Markdown for them.
#
#   scripts/pr-asset.sh <pr-number> <image>...
#
# Commits the images to pr-<number>/ on the orphan pr-assets branch, without
# touching your checkout, and prints one ![name](url) line per image. The URLs
# point at that commit, so later pushes can't change or break them. The
# branch never merges into main. The repo is public: everything pushed here
# stays public, even if deleted later.
set -euo pipefail

BRANCH=pr-assets
die() { echo "pr-asset: $*" >&2; exit 1; }

(($# >= 2)) || die "usage: scripts/pr-asset.sh <pr-number> <image>..."
PR="$1"; shift
[[ $PR =~ ^[0-9]+$ ]] || die "PR number must be digits: $PR"
for f in "$@"; do
  [[ -f $f ]] || die "no such file: $f"
  [[ $(basename "$f") =~ ^[A-Za-z0-9._-]+$ ]] || die "rename to letters, digits, . _ - only: $f"
done
dups="$(for f in "$@"; do basename "$f"; done | sort | uniq -d)"
[[ -z $dups ]] || die "two images share a name (one would overwrite the other): $dups"

REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
INDEX="$(mktemp)"
trap 'rm -f "$INDEX"' EXIT

publish() {
  local parent="" tree commit
  if git fetch -q origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" 2>/dev/null; then
    parent="$(git rev-parse "refs/remotes/origin/$BRANCH")"
    GIT_INDEX_FILE="$INDEX" git read-tree "$parent"
  else
    rm -f "$INDEX"
  fi
  for f in "$@"; do
    GIT_INDEX_FILE="$INDEX" git update-index --add \
      --cacheinfo "100644,$(git hash-object -w "$f"),pr-$PR/$(basename "$f")"
  done
  tree="$(GIT_INDEX_FILE="$INDEX" git write-tree)"
  commit="$(git commit-tree "$tree" ${parent:+-p "$parent"} -m "Images for #$PR")"
  # A plain push (no force): if another push landed first, it's rejected and
  # we rebuild on top of it.
  git push -q origin "$commit:refs/heads/$BRANCH" >&2 || return 1
  echo "$commit"
}

commit="$(publish "$@")" || commit="$(publish "$@")" || die "push to $BRANCH failed twice"
for f in "$@"; do
  name="$(basename "$f")"
  echo "![${name%.*}](https://raw.githubusercontent.com/$REPO/$commit/pr-$PR/$name)"
done

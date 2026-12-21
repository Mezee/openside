#!/usr/bin/env bash
# Merge committed refs into a new review branch. Never switch a checkout,
# push a branch, run fetched code, or touch an installed application.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
[[ $# == 2 ]] || { echo "Usage: bash scripts/stage-upstream.sh MAINTAINED_REF UPSTREAM_REF" >&2; exit 2; }
base=$(git rev-parse --verify --end-of-options "$1^{commit}")
incoming=$(git rev-parse --verify --end-of-options "$2^{commit}")
meeting=943394c7ca61d04c8573f381862a71220d0bbd53
preview=a312fb7eca44a249a448697f50b8c368095c0b16
replay=752c434deae92a1207193e02b2fd000b13586516
tmp=$(mktemp -d)
trap 'rm -f "$tmp/index" "$tmp/index.lock" "$tmp/tree" "$tmp/patch"; rmdir "$tmp"' EXIT
for change in "$meeting" "$preview" "$replay"; do
  git merge-base --is-ancestor "$change" "$base" || {
    echo "STOP: the maintained branch is missing $change" >&2
    exit 1
  }
done
if ! git merge-tree --write-tree "$base" "$incoming" > "$tmp/tree"; then
  echo 'STOP: resolve upstream conflicts separately and run this check again.' >&2
  tail -n +2 "$tmp/tree" >&2
  exit 1
fi
tree=$(head -n 1 "$tmp/tree")
# An ancestor check does not catch a later revert. Check each protected
# patch against the proposed files without altering the caller's index.
export GIT_INDEX_FILE="$tmp/index"
git read-tree "$tree"
for change in "$meeting" "$preview" "$replay"; do
  git diff --binary --no-ext-diff "$change^" "$change" > "$tmp/patch"
  git apply --cached --reverse --check "$tmp/patch" || {
    echo "STOP: review the changed or missing patch $change before updating." >&2
    exit 1
  }
done
unset GIT_INDEX_FILE
if git merge-base --is-ancestor "$incoming" "$base"; then
  result=$base
else
  result=$(git commit-tree "$tree" -p "$base" -p "$incoming" -m "Stage OpenSide upstream $incoming with maintained recording fixes")
fi
branch="review/openside-${base:0:12}-${incoming:0:12}"
ref=refs/heads/$branch
if git show-ref --verify --quiet "$ref"; then
  test "$(git rev-parse "$ref^{tree}")" = "$tree"
  git merge-base --is-ancestor "$base" "$ref"
  git merge-base --is-ancestor "$incoming" "$ref"
else
  git update-ref "$ref" "$result" ""
fi
echo "$branch"

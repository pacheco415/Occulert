#!/bin/sh
# Print recorded owner-review candidates whose fetched origin tip still matches.
set -eu
cd "$(git rev-parse --show-toplevel)"
awk -F '`' '/^\| `/ {print $2, $4}' docs/branch-inventory/merged-2026-11-29.md |
while read -r branch recorded; do
  current=$(git rev-parse --verify --quiet "refs/remotes/origin/$branch") || continue
  if [ "$current" = "$recorded" ]; then
    printf '%s\t%s\n' "$branch" "$current"
  fi
done

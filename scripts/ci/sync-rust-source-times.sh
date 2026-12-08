#!/usr/bin/env bash
set -euo pipefail

# Cargo decides a workspace crate is up to date by comparing source file times with its build outputs.
# A fresh checkout stamps every file "now", so a restored cache would rebuild all of them.
# This makes the times match what the cache was built from:
#   record   remember the commit this cache was built from.
#   restore  give every tracked file an old time, then touch only the files that changed since that commit.
# Without a usable recorded commit, restore does nothing, so Cargo rebuilds everything. That is slow but correct.

mode="${1:?usage: sync-rust-source-times.sh record|restore}"
cache_root="${EXEC_CI_CACHE_ROOT:-${HOME}/.cache/exec-ci}/rust"
marker="${cache_root}/.built-from-commit"

case "$mode" in
  record)
    mkdir -p "$cache_root"
    git rev-parse HEAD > "$marker"
    echo "Recorded cache source commit $(cat "$marker")"
    ;;
  restore)
    if [[ ! -s "$marker" ]]; then
      echo "No recorded cache commit: leaving file times alone, Cargo will rebuild workspace crates."
      exit 0
    fi
    built_from="$(cat "$marker")"
    if ! git cat-file -e "${built_from}^{commit}" 2>/dev/null; then
      echo "Cache commit ${built_from} is not in this checkout: leaving file times alone."
      exit 0
    fi
    git ls-files -z | xargs -0 touch -t 200001010000
    changed=0
    while IFS= read -r -d '' file; do
      [[ -e "$file" ]] || continue
      touch "$file"
      changed=$((changed + 1))
    done < <(git -c core.quotepath=false diff --name-only --no-renames -z "$built_from" HEAD)
    echo "Aged tracked files to match cache commit ${built_from}; ${changed} changed since then."
    ;;
  *)
    echo "usage: sync-rust-source-times.sh record|restore" >&2
    exit 2
    ;;
esac

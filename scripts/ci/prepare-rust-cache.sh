#!/usr/bin/env bash
set -euo pipefail

# Isolate persistent Cargo target directories per self-hosted runner slot so two
# concurrent runners on the same Mac never block on one Cargo target lock.
# Daily GC uses two tiers:
#   1. Hard size cap backstop (wipes target dirs if total cache exceeds budget, e.g. after toolchain bumps).
#   2. Targeted pruning of superseded hashed workspace executables and .dSYM bundles in deps/,
#      preserving third-party .rlib/.rmeta/.dylib artifacts so daily GC never forces cold rebuilds.

github_env="${GITHUB_ENV:?GITHUB_ENV is required}"

safe_runner="$(
  printf '%s' "${RUNNER_NAME:-local}" \
    | LC_ALL=C tr -cs 'A-Za-z0-9._-' '_' \
    | sed 's/^_//; s/_$//'
)"
if [[ -z "$safe_runner" || "$safe_runner" == "." || "$safe_runner" == ".." ]]; then
  safe_runner="local"
fi

cache_base="${EXEC_CI_CACHE_ROOT:-${HOME}/.cache/exec-ci}"
runner_root="${cache_base%/}/rust/${safe_runner}"
desktop_target="${runner_root}/desktop-target"
engine_target="${runner_root}/engine-target"
max_cache_kb="${EXEC_CI_MAX_RUST_CACHE_KB:-16777216}"
keep_per_prefix="${EXEC_CI_KEEP_BINS_PER_PREFIX:-4}"

mkdir -p "$desktop_target" "$engine_target"

prune_deps_dir() {
  local deps_dir="$1" entry
  [[ -d "$deps_dir" ]] || return 0

  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    rm -rf "$deps_dir/$entry" "$deps_dir/$entry.d" "$deps_dir/$entry.dSYM"
  done < <(
    while IFS= read -r entry; do
      if [[ "$entry" =~ ^[A-Za-z0-9_]+-[0-9a-f]{16}$ && -f "$deps_dir/$entry" && -x "$deps_dir/$entry" && ! -L "$deps_dir/$entry" ]]; then
        printf '%s\n' "$entry"
      fi
    done < <(ls -1t "$deps_dir" 2>/dev/null) | awk -v keep="$keep_per_prefix" '
      {
        prefix = $0
        sub(/-[0-9a-f]{16}$/, "", prefix)
        if (++count[prefix] > keep) print $0
      }
    '
  )

  local dsym base
  for dsym in "$deps_dir"/*.dSYM; do
    [[ -e "$dsym" || -L "$dsym" ]] || continue
    base="${dsym%.dSYM}"
    if [[ ! -e "$base" ]]; then
      rm -rf "$dsym"
    fi
  done
}

today_utc="$(date -u +%Y-%m-%d)"
gc_marker="${runner_root}/.last-gc-day"
last_gc_day=""
if [[ -f "$gc_marker" ]]; then
  last_gc_day="$(tr -d '[:space:]' < "$gc_marker")"
fi

if [[ "$last_gc_day" != "$today_utc" ]]; then
  used_kb="$(du -sk "$runner_root" | awk '{print $1}')"
  if [[ "$used_kb" =~ ^[0-9]+$ ]] && (( used_kb > max_cache_kb )); then
    rm -rf "$desktop_target" "$engine_target"
    mkdir -p "$desktop_target" "$engine_target"
  else
    for deps_dir in \
      "$desktop_target/debug/deps" \
      "$desktop_target/release/deps" \
      "$desktop_target/aarch64-apple-darwin/release/deps" \
      "$engine_target/debug/deps" \
      "$engine_target/release/deps" \
      "$engine_target/aarch64-apple-darwin/release/deps"; do
      prune_deps_dir "$deps_dir"
    done
  fi

  printf '%s\n' "$today_utc" > "$gc_marker"
fi

cargo_target="$desktop_target"
case "${EXEC_CI_CARGO_TARGET:-desktop}" in
  desktop) cargo_target="$desktop_target" ;;
  engine) cargo_target="$engine_target" ;;
  *)
    printf 'prepare-rust-cache.sh: invalid EXEC_CI_CARGO_TARGET=%s (expected desktop or engine)\n' "${EXEC_CI_CARGO_TARGET}" >&2
    exit 1
    ;;
esac

{
  printf 'CARGO_TARGET_DIR=%s\n' "$cargo_target"
  printf 'EXEC_SIDECAR_CARGO_TARGET_DIR=%s\n' "$desktop_target"
  printf 'EXEC_ENGINE_CARGO_TARGET_DIR=%s\n' "$engine_target"
  printf 'CARGO_INCREMENTAL=0\n'
} >> "$github_env"

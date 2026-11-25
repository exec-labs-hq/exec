# Sourced by dev-stack.sh. Only this launcher owns the fixed workspace dev build.

dev_build_is_managed() {
  [[ -z "${CARGO_TARGET_DIR:-}${CARGO_BUILD_TARGET_DIR:-}${CARGO_BUILD_BUILD_DIR:-}${EXEC_SIDECAR_CARGO_TARGET_DIR:-}${EXEC_ENGINE_CARGO_TARGET_DIR:-}" \
    && "${EXEC_ISOLATED_QA:-}" != 1 ]]
}

lock_dev_build() {
  local state="$ROOT/.exec" owner started current probe
  [[ ! -L "$state" ]] || die "[dev] expected an ordinary .exec directory"
  mkdir -p "$state"
  [[ ! -L "$state/dev-build.lock" && ! -L "$state/dev-build-owner" ]] || die "[dev] unsafe dev build lock path"
  # Keep the lock inode while this launcher and its desktop process own the build.
  exec 9>>"$state/dev-build.lock" || die "[dev] could not open the workspace build lock"
  if command -v lockf >/dev/null 2>&1; then
    lockf -s -t 0 9 || die "[dev] another desktop launch owns this workspace"
  else
    require_command flock
    flock -n 9 || die "[dev] another desktop launch owns this workspace"
  fi
  # If the desktop leader was killed, Cargo or Tauri can still hold the same
  # supervisor-created process group after its lock descriptor closes.
  if [[ -f "$state/dev-build-owner" ]]; then
    IFS=$'\t' read -r owner started < "$state/dev-build-owner" || true
    [[ "$owner" =~ ^[1-9][0-9]{0,8}$ ]] || die "[dev] invalid dev build owner record"
    if probe="$(LC_ALL=C kill -0 -- "-$owner" 2>&1)" || [[ "$probe" != *"No such process"* ]]; then
      current="$(dev_process_start "$owner")"
      if [[ -z "$started" || -z "$current" || "$started" == "$current" ]]; then
        die "[dev] cannot confirm the previous desktop process group exited"
      fi
    fi
    rm -f -- "$state/dev-build-owner"
  fi
}

dev_process_start() {
  local started
  started="$(LC_ALL=C TZ=UTC ps -p "$1" -o lstart= 2>/dev/null)" || return 0
  started="$(printf '%s\n' "$started" | LC_ALL=C sed 's/^ *//;s/ *$//')"
  local pattern='^[A-Za-z]{3} [A-Za-z]{3} {1,2}[0-9]{1,2} [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$'
  if [[ "$started" =~ $pattern ]]; then printf '%s\n' "$started"; fi
}

dev_build_fingerprint() {
  (
    cd "$ROOT" || exit 1
    "${RUSTC:-rustc}" -vV || exit 1
    local key file
    for key in RUSTC RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER RUSTFLAGS CARGO_ENCODED_RUSTFLAGS \
      RUSTUP_TOOLCHAIN CARGO_BUILD_TARGET ${!CARGO_TARGET_@} ${!CARGO_PROFILE_@}; do
      printf '%s=%s\n' "$key" "${!key:-}"
    done
    for file in "${CARGO_HOME:-$HOME/.cargo}"/config{,.toml} .cargo/config{,.toml} rust-toolchain{,.toml}; do
      if [[ -f "$file" ]]; then shasum -a 256 "$file" || exit 1; fi
    done
  ) | shasum -a 256 | cut -d ' ' -f 1
}

prepare_dev_build() {
  local directory="$ROOT/.exec/dev-build" key previous="" temporary
  dev_build_is_managed || return 0
  export CARGO_INCREMENTAL=0
  export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-line-tables-only}"
  export CARGO_PROFILE_DEV_SPLIT_DEBUGINFO="${CARGO_PROFILE_DEV_SPLIT_DEBUGINFO:-off}"
  key="$(dev_build_fingerprint)" || die "[dev] could not identify the Rust build configuration"
  recover_empty_dev_build "$directory"
  if [[ -e "$directory" || -L "$directory" ]]; then
    previous="$(owned_dev_build_fingerprint "$directory")"
    # Cargo handles incremental dependency changes. Rebuild at a configuration
    # boundary or if obsolete artifacts inflate the idle generation past 16 GiB.
    local used_kib
    used_kib="$(du -sk "$directory" | cut -f 1)"
    if [[ "$key" != "$previous" ]] || (( used_kib > 16777216 )); then
      echo "[dev] replacing the workspace Rust build"
      rm -rf -- "$directory/desktop" "$directory/engine"
    fi
  fi
  if [[ "$key" != "$previous" ]]; then
    temporary="$(mktemp "$ROOT/.exec/.dev-build-fingerprint.XXXXXX")"
    printf '%s\n' "$key" > "$temporary"
    mv -f -- "$temporary" "$ROOT/.exec/dev-build-fingerprint"
  fi
  mkdir -p "$directory"
  export CARGO_TARGET_DIR="$directory/desktop"
  export EXEC_SIDECAR_CARGO_TARGET_DIR="$CARGO_TARGET_DIR"
  export EXEC_ENGINE_CARGO_TARGET_DIR="$directory/engine"
}

owned_dev_build_fingerprint() {
  local directory="$1" fingerprint="$ROOT/.exec/dev-build-fingerprint" previous target
  [[ -d "$directory" && ! -L "$directory" && -f "$fingerprint" && ! -L "$fingerprint" ]] \
    || die "[dev] expected an Exec-owned development build directory"
  read -r previous < "$fingerprint" && [[ "$previous" =~ ^[0-9a-f]{64}$ ]] \
    || die "[dev] invalid development build fingerprint"
  for target in "$directory/desktop" "$directory/engine"; do
    [[ ! -L "$target" && ( ! -e "$target" || -d "$target" ) ]] || die "[dev] expected an ordinary Rust target at $target"
  done
  printf '%s\n' "$previous"
}

recover_empty_dev_build() {
  local directory="$1" fingerprint="$ROOT/.exec/dev-build-fingerprint"
  if [[ -d "$directory" && ! -L "$directory" && ! -e "$fingerprint" && ! -L "$fingerprint" ]]; then
    rmdir -- "$directory" 2>/dev/null || die "[dev] move the unrecognized dev-build directory before continuing"
  fi
}

record_dev_build_process_group() {
  if kill -0 -- "-$$" 2>/dev/null; then
    printf '%s\t%s\n' "$$" "$(dev_process_start "$$")" > "$ROOT/.exec/dev-build-owner"
    trap release_dev_build_process_group EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
  fi
}

release_dev_build_process_group() {
  local members status=0
  # pgrep skips its own PID. macOS also skips the shell that launched it,
  # so no matches and a match for only the leader both mean the group drained.
  members="$(exec pgrep -g "$$" '.' 2>/dev/null)" || status=$?
  if [[ "$status" == 1 || ( "$status" == 0 && "$members" == "$$" ) ]]; then
    rm -f -- "$ROOT/.exec/dev-build-owner"
  fi
}

clean_dev_build() {
  dev_build_is_managed || return 0
  lock_dev_build
  clean_locked_dev_build
}

clean_locked_dev_build() {
  local directory="$ROOT/.exec/dev-build"
  recover_empty_dev_build "$directory"
  [[ -e "$directory" || -L "$directory" ]] || return 0
  owned_dev_build_fingerprint "$directory" >/dev/null
  echo "[dev] clearing the workspace Rust build"
  rm -rf -- "$directory/desktop" "$directory/engine"
}

run_clean() {
  lock_dev_build
  if [[ "$(uname -s)" == Darwin ]]; then
    local native="$DESKTOP_DIR/src-tauri" qa_lock="$DESKTOP_DIR/src-tauri/target/.qa-build.lock"
    [[ ! -L "$ROOT/apps" && ! -L "$DESKTOP_DIR" && ! -L "$native" && ! -L "$native/target" && ! -L "$qa_lock" ]] \
      || die "[dev] unsafe QA build lock path"
    mkdir -p "$native/target"
    exec 8>>"$qa_lock"
    /usr/bin/lockf -s -t 0 8 || die "[dev] isolated QA is using this checkout’s build files"
    node "$ROOT/scripts/qa/qa-build.mjs" --check-groups "$ROOT"
  fi
  clean_locked_dev_build
  EXEC_DEV_CLEAN_LOCKED=1 "$@"
}

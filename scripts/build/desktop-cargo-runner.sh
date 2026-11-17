#!/bin/bash
set -euo pipefail

# Tauri uses `cargo run` for each native development reload. Refresh the
# packaged inputs before tauri-build copies them beside the app executable.
if [[ "${1:-}" == "run" ]]; then
  if [[ "$(uname -s)" == "Darwin" ]]; then
    if [[ -z "${EXEC_LOCAL_SIGNING_IDENTITY:-}" ]]; then
      if [[ "${EXEC_ISOLATED_QA:-}" == "1" ]]; then
        export EXEC_LOCAL_SIGNING_IDENTITY="Exec Local QA Code Signing"
      else
        export EXEC_LOCAL_SIGNING_IDENTITY="Exec Local Dev Code Signing"
      fi
      identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
      if [[ "$identities" != *"\"$EXEC_LOCAL_SIGNING_IDENTITY\""* ]]; then
        export EXEC_LOCAL_SIGNING_IDENTITY="-"
        printf '%s\n' 'Local signing certificate unavailable; using ad-hoc development signing.' >&2
      fi
    fi
    signed_runner="$(dirname -- "$0")/desktop-signed-runner.sh"
    export CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER="$signed_runner"
    export CARGO_TARGET_X86_64_APPLE_DARWIN_RUNNER="$signed_runner"
  fi
  node "$(dirname -- "$0")/build-execd-sidecars.mjs" --host
  node "$(dirname -- "$0")/../../packages/studio/packages/host/scripts/bundle.mjs"
fi

# Keep Tauri in charge of the actual Cargo PID when it stops or reloads.
exec cargo "$@"

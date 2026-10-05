#!/bin/bash
set -euo pipefail

# Tauri uses `cargo run` for each native development reload. Refresh the
# packaged inputs before tauri-build copies them beside the app executable.
if [[ "${1:-}" == "run" ]]; then
  node "$(dirname -- "$0")/build-execd-sidecars.mjs" --host
fi

# Keep Tauri in charge of the actual Cargo PID when it stops or reloads.
exec cargo "$@"

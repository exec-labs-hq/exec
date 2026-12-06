#!/usr/bin/env bash
# Stops the second compile of app-native after `cargo test --no-run`.
#
# tauri-codegen writes the generated Info.plist into OUT_DIR while rustc expands the Tauri context macro, so its
# mtime lands AFTER the dependency marker cargo compares against. The next cargo invocation therefore sees a
# newer input and compiles the crate again (81 s on a hosted runner), then finds it fresh. The files are written
# only when their content changes, so backdating them is safe: cargo no longer thinks they changed, and a real
# change still rewrites them with a new mtime.
set -euo pipefail

target_dir="${CARGO_TARGET_DIR:-target}"
profile_dir="${1:-debug}"
shopt -s nullglob
aged=0
for out in "$target_dir/$profile_dir"/build/app-native-*/out; do
  [ -d "$out" ] || continue
  while IFS= read -r -d '' file; do
    touch -t 200001010000 "$file"
    aged=$((aged + 1))
  done < <(find "$out" -maxdepth 1 -type f -print0)
done
echo "aged $aged generated files under $target_dir/$profile_dir/build/app-native-*/out"

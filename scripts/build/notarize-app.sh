#!/usr/bin/env bash
set -euo pipefail

app="${1:?path to signed Exec.app}"
profile="${EXEC_NOTARY_PROFILE:?notarytool Keychain profile is required}"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/exec-notary.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

args=(--keychain-profile "$profile" --wait)
if [ -n "${EXEC_NOTARY_KEYCHAIN:-}" ]; then
  args+=(--keychain "$EXEC_NOTARY_KEYCHAIN")
fi
/usr/bin/ditto -c -k --keepParent "$app" "$scratch/Exec.zip"
/usr/bin/xcrun notarytool submit "$scratch/Exec.zip" "${args[@]}"
/usr/bin/xcrun stapler staple "$app"
/usr/bin/xcrun stapler validate "$app"

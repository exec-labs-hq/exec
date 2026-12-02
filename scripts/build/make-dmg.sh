#!/usr/bin/env bash
# Build the Exec installer DMG from a finished Exec.app.
# Usage: make-dmg.sh <Exec.app> <output.dmg>
# Window chrome (toolbar, path bar, status bar, sidebar) is switched off in the Finder window
# record, which Tauri's own DMG bundler cannot write. dmgbuild writes that record directly.
set -euo pipefail

app="${1:?path to Exec.app}"
out="${2:?output .dmg path}"
arch="$(uname -m)"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

/usr/bin/codesign --verify --deep --strict "$app"
if [ -n "${EXEC_NOTARY_PROFILE:-}" ]; then
  : "${APPLE_SIGNING_IDENTITY:?Developer ID Application identity required for notarization}"
  /usr/bin/codesign --verify -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
  node "$root/scripts/build/verify-execd-package.mjs" --app "$app" --architecture "$arch" --signing-mode release
  node "$root/scripts/build/verify-exec-media-package.mjs" --app "$app" --architecture "$arch"
  node "$root/scripts/build/verify-exec-notify-package.mjs" --app "$app" --architecture "$arch"
  /usr/sbin/spctl --assess --type execute --verbose=4 "$app"
fi

dmg_dir="$root/apps/desktop/src-tauri/dmg"
rm -rf "$root/desktop-build/.dmgbuild-venv"
venv="$root/.exec/tools/dmgbuild-venv"

if [ ! -x "$venv/bin/dmgbuild" ] || ! "$venv/bin/python" -c "import dmgbuild" >/dev/null 2>&1; then
  rm -rf "$venv"
  mkdir -p "$(dirname "$venv")"
  python3 -m venv "$venv"
  env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" \
    "$venv/bin/pip" install --quiet --disable-pip-version-check "dmgbuild==2.0.0"
fi

mkdir -p "$(dirname "$out")"
staging="$(mktemp -d "$(dirname "$out")/.exec-dmg.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
staged_dmg="$staging/Exec.dmg"
EXEC_DMG_DIR="$dmg_dir" \
EXEC_DMG_APP="$app" \
EXEC_DMG_ICON="$root/apps/desktop/src-tauri/icons/icon.icns" \
  "$venv/bin/dmgbuild" -s "$dmg_dir/settings.py" Exec "$staged_dmg"

if [ -n "${EXEC_NOTARY_PROFILE:-}" ]; then
  /usr/bin/codesign --sign "$APPLE_SIGNING_IDENTITY" --timestamp --identifier com.exec.app.dmg "$staged_dmg"
  notary_args=(--keychain-profile "$EXEC_NOTARY_PROFILE" --wait)
  if [ -n "${EXEC_NOTARY_KEYCHAIN:-}" ]; then
    notary_args+=(--keychain "$EXEC_NOTARY_KEYCHAIN")
  fi
  /usr/bin/xcrun notarytool submit "$staged_dmg" "${notary_args[@]}"
  /usr/bin/xcrun stapler staple "$staged_dmg"
  /usr/bin/xcrun stapler validate "$staged_dmg"
  /usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=4 "$staged_dmg"
fi
/usr/bin/hdiutil verify "$staged_dmg"
mv -f "$staged_dmg" "$out"

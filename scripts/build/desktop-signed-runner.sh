#!/bin/bash
set -euo pipefail

# Cargo passes the newly linked executable first, then the app arguments.
binary="${1:?Cargo did not provide a native executable}"
shift
identity="${EXEC_LOCAL_SIGNING_IDENTITY:?Set a local development signing identity}"
identifier="com.exec.app"
if [[ "${EXEC_ISOLATED_QA:-}" == "1" ]]; then
  identifier="com.exec.app.qa"
fi

details="$(/usr/bin/codesign --display --verbose=4 "$binary" 2>&1 || true)"
authority="Authority=$identity"
if [[ "$identity" == "-" ]]; then
  authority="Signature=adhoc"
fi
if ! printf '%s\n' "$details" | grep -Fqx "$authority" ||
   ! printf '%s\n' "$details" | grep -Fqx "Identifier=$identifier"; then
  /usr/bin/codesign --force --sign "$identity" --identifier "$identifier" "$binary"
fi
/usr/bin/codesign --verify --strict "$binary"
exec "$binary" "$@"

#!/usr/bin/env bash
set -euo pipefail

source_dir="${1:?absolute ONNX Runtime source checkout required}"
output="${2:?absolute output directory required}"
if [[ $# != 2 || "$source_dir" != /* || "$output" != /* || -e "$output" || -L "$output" ]]; then
  printf '%s\n' 'Provide an absolute source checkout and a new absolute output directory.' >&2
  exit 1
fi
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != x86_64 ]]; then
  printf '%s\n' 'Build the Intel ONNX Runtime archive in an x86_64 macOS environment.' >&2
  exit 1
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
deployment_target="$(node -p 'require(process.argv[1]).bundle.macOS.minimumSystemVersion' "$root/apps/desktop/src-tauri/tauri.conf.json")"
parent="$(dirname "$output")"
mkdir -p "$parent"
scratch="$(mktemp -d "$parent/.exec-onnxruntime-build.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/install"

# Build the upstream shared-library target to compile its complete static
# dependency closure (including re2). Only the archives enter the output.
cmake -S "$source_dir/cmake" -B "$scratch/build" -G Ninja --compile-no-warning-as-error \
  -DBUILD_SHARED_LIBS=OFF \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES=x86_64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$deployment_target" \
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  -DFETCHCONTENT_TRY_FIND_PACKAGE_MODE=NEVER \
  -Donnxruntime_BUILD_SHARED_LIB=ON \
  -Donnxruntime_BUILD_UNIT_TESTS=OFF \
  -Donnxruntime_BUILD_FOR_NATIVE_MACHINE=OFF \
  -Donnxruntime_CLIENT_PACKAGE_BUILD=ON \
  -Donnxruntime_USE_COREML=OFF
cmake --build "$scratch/build" --target onnxruntime --parallel 4

find "$scratch/build" -type f -name '*.a' -print0 | LC_ALL=C sort -z > "$scratch/archives"
archives=()
while IFS= read -r -d '' archive; do
  archives+=("$archive")
done < "$scratch/archives"
library="$scratch/install/libonnxruntime.a"
/usr/bin/libtool -static -no_warning_for_no_symbols -o "$library" "${archives[@]}"
if [[ "$(/usr/bin/lipo -archs "$library")" != x86_64 ]]; then
  printf '%s\n' 'The ONNX Runtime archive must contain only x86_64 objects.' >&2
  exit 1
fi

# Exercise the same C ABI that ort-sys will link. The executable also catches
# an incomplete archive before it can be cached.
cat > "$scratch/check.c" <<'EOF'
#include "onnxruntime_c_api.h"

int main(void) {
  return OrtGetApiBase()->GetApi(24) == NULL;
}
EOF
/usr/bin/xcrun clang -arch x86_64 -mmacosx-version-min="$deployment_target" \
  -Wl,-fatal_warnings -I "$source_dir/include/onnxruntime/core/session" "$scratch/check.c" \
  "$library" -lc++ -framework Foundation -o "$scratch/check"
"$scratch/check"

/usr/bin/install -m 0644 "$source_dir/LICENSE" "$source_dir/ThirdPartyNotices.txt" "$scratch/install"
node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$scratch/install" "$output"

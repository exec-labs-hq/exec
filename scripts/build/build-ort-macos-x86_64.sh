#!/usr/bin/env bash
set -euo pipefail

# Build a self-contained static libonnxruntime.a for macOS x86_64 (Intel).
#
# Why: ort = "=2.0.0-rc.12" (ONNX Runtime v1.24.2) has no upstream prebuilt
# x86_64-apple-darwin binary. ort-sys automatically links $ORT_LIB_PATH/libonnxruntime.a
# ahead of download-binaries when ORT_LIB_PATH is set, keeping exec-audiod
# self-contained with zero runtime dylib dependencies.

output_dir="${1:?absolute output directory required}"
if [[ "$output_dir" != /* ]]; then
  echo "Provide an absolute output directory for libonnxruntime.a." >&2
  exit 1
fi
if [[ -L "$output_dir" ]]; then
  echo "Refusing symlink output directory: $output_dir" >&2
  exit 1
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
pin="$root/scripts/build/ort-x86_64-pin.json"
tauri_conf="$root/apps/desktop/src-tauri/tauri.conf.json"

ort_version="$(node -p 'require(process.argv[1]).version' "$pin")"
ort_tag="$(node -p 'require(process.argv[1]).gitTag' "$pin")"
ort_repo="$(node -p 'require(process.argv[1]).repoUrl' "$pin")"
deployment_target="$(node -p 'require(process.argv[1]).bundle.macOS.minimumSystemVersion' "$tauri_conf")"

lib_out="$output_dir/libonnxruntime.a"
meta_out="$output_dir/ort-metadata.json"

# Fast-path cache hit: verify existing archive matches pinned version, deployment target, and x86_64 arch.
if [[ -f "$lib_out" && ! -L "$lib_out" && -f "$meta_out" && ! -L "$meta_out" ]]; then
  if node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");
    const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const [expectedVer, expectedTarget, libPath] = process.argv.slice(2);
    if (meta.version !== expectedVer || meta.deploymentTarget !== expectedTarget || meta.arch !== "x86_64") {
      process.exit(1);
    }
    const sha = crypto.createHash("sha256").update(fs.readFileSync(libPath)).digest("hex");
    if (meta.sha256 !== sha) process.exit(1);
  ' "$meta_out" "$ort_version" "$deployment_target" "$lib_out"; then
    if /usr/bin/lipo -archs "$lib_out" 2>/dev/null | tr ' ' '\n' | grep -qx 'x86_64'; then
      echo "Reusing cached ONNX Runtime v${ort_version} static library at ${lib_out}"
      exit 0
    fi
  fi
  echo "Cached ONNX Runtime artifact failed verification; rebuilding from source." >&2
fi

scratch="$(mktemp -d "${TMPDIR:-/tmp}/exec-ort-src.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

echo "Cloning ONNX Runtime ${ort_tag} (${ort_repo})..."
git clone --depth 1 --branch "$ort_tag" --recursive --shallow-submodules "$ort_repo" "$scratch/onnxruntime"

cd "$scratch/onnxruntime"

# Build the Apple static framework so ONNX Runtime's own CMake graph runs
# Apple's single-object pre-link + libtool -static into one clean archive
# without duplicate protobuf/absl symbol collisions.
./build.sh \
  --config Release \
  --cmake_generator Xcode \
  --update --build \
  --parallel "${CARGO_BUILD_JOBS:-4}" \
  --skip_tests \
  --skip_submodule_sync \
  --compile_no_warning_as_error \
  --build_apple_framework \
  --macos MacOSX \
  --apple_sysroot macosx \
  --apple_deploy_target "$deployment_target" \
  --osx_arch x86_64 \
  --cmake_extra_defines \
    onnxruntime_BUILD_UNIT_TESTS=OFF \
    onnxruntime_ENABLE_PYTHON=OFF \
    onnxruntime_USE_COREML=OFF \
    onnxruntime_BUILD_BENCHMARKS=OFF

static_lib="$(find build -path '*/static_framework/onnxruntime.framework/onnxruntime' -type f | head -n 1)"
if [[ -z "$static_lib" || ! -f "$static_lib" ]]; then
  echo "Expected merged static archive under build/*/static_framework/onnxruntime.framework/onnxruntime." >&2
  exit 1
fi

archs="$(/usr/bin/lipo -archs "$static_lib")"
if ! printf '%s\n' "$archs" | tr ' ' '\n' | grep -qx 'x86_64'; then
  echo "Built ONNX Runtime archive does not contain x86_64 (found: ${archs})." >&2
  exit 1
fi

mkdir -p "$output_dir"
tmp_lib="${lib_out}.$$.tmp"
tmp_meta="${meta_out}.$$.tmp"
cp "$static_lib" "$tmp_lib"
chmod 0644 "$tmp_lib"

sha256="$(/usr/bin/shasum -a 256 "$tmp_lib" | awk '{print $1}')"
node -e '
  const fs = require("node:fs");
  const [outPath, version, deploymentTarget, sha256] = process.argv.slice(1);
  const payload = { version, arch: "x86_64", deploymentTarget, sha256 };
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
' "$tmp_meta" "$ort_version" "$deployment_target" "$sha256"

mv "$tmp_lib" "$lib_out"
mv "$tmp_meta" "$meta_out"
echo "Built ONNX Runtime v${ort_version} (x86_64, macOS ${deployment_target}+) -> ${lib_out}"

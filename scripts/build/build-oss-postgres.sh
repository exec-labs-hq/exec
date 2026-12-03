#!/usr/bin/env bash
set -euo pipefail

prefix="${1:?absolute output prefix required}"
if [[ "$prefix" != /* || -e "$prefix" || -L "$prefix" ]]; then
  echo "Provide a new absolute PostgreSQL output prefix." >&2
  exit 1
fi
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
pin="$root/scripts/build/oss-postgres-pin.json"
version="$(node -p 'require(process.argv[1]).version' "$pin")"
checksum="$(node -p 'require(process.argv[1]).sha256' "$pin")"
export MACOSX_DEPLOYMENT_TARGET="$(node -p 'require(process.argv[1]).bundle.macOS.minimumSystemVersion' "$root/apps/desktop/src-tauri/tauri.conf.json")"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/exec-postgres-source.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

cd "$scratch"
archive="postgresql-$version.tar.bz2"
/usr/bin/curl --fail --silent --show-error --location --proto '=https' \
  --max-time 180 --output "$archive" "https://ftp.postgresql.org/pub/source/v$version/$archive"
printf '%s  %s\n' "$checksum" "$archive" | /usr/bin/shasum -a 256 --check
/usr/bin/tar -xf "$archive"
cd "postgresql-$version"

# The private cluster uses SCRAM over a Unix socket and plain logical dumps.
# Build without optional third-party libraries that could raise the OS floor.
CC=/usr/bin/clang ./configure --prefix="$prefix" --without-icu --without-readline --without-zlib
make -j "${CARGO_BUILD_JOBS:-4}"
make install
/usr/bin/install -m 0644 COPYRIGHT "$prefix/COPYRIGHT"

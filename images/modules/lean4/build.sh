#!/usr/bin/env bash
set -euo pipefail

# Build lean4.img (zstd-compressed EROFS standalone /opt/lean4 image from official Lean 4 linux_aarch64 release)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT_DIR/dist-images}"
LEAN_VERSION="${LEAN_VERSION:-4.16.0}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

TARBALL="lean-${LEAN_VERSION}-linux_aarch64.tar.zst"
URL="https://github.com/leanprover/lean4/releases/download/v${LEAN_VERSION}/${TARBALL}"

echo "[lean4/build.sh] Downloading Lean ${LEAN_VERSION} (linux_aarch64) from ${URL}..."
curl -fsSL -o "$WORK_DIR/$TARBALL" "$URL"

mkdir -p "$WORK_DIR/lean4-root"
echo "[lean4/build.sh] Extracting ${TARBALL}..."
tar --use-compress-program=unzstd -xf "$WORK_DIR/$TARBALL" --strip-components=1 -C "$WORK_DIR/lean4-root"

# Verify lean binary is present
if [ ! -x "$WORK_DIR/lean4-root/bin/lean" ]; then
  echo "Error: bin/lean not found in extracted archive" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
bash "$ROOT_DIR/images/scripts/pack-erofs.sh" "$WORK_DIR/lean4-root" "$OUT_DIR/lean4.img" "kwmod_lean4" 15

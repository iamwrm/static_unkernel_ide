#!/usr/bin/env bash
set -euo pipefail

# Build base.img (zstd-compressed EROFS) from images/base/Dockerfile (debian:13-slim arm64)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT_DIR/dist-images}"
BASE_IMAGE="${BASE_IMAGE:-static-unkernel-base:local}"
WORK_DIR="$(mktemp -d)"

echo "[base/build.sh] Building Docker image '${BASE_IMAGE}' (linux/arm64)..."
docker build --platform=linux/arm64 -t "$BASE_IMAGE" "$SCRIPT_DIR"

CID=$(docker create --platform=linux/arm64 "$BASE_IMAGE")
trap 'docker rm -f "$CID" >/dev/null 2>&1 || true; rm -rf "$WORK_DIR"' EXIT

mkdir -p "$WORK_DIR/rootfs"
echo "[base/build.sh] Exporting rootfs..."
docker export "$CID" | tar -C "$WORK_DIR/rootfs" -xf -

# Trim docs/man/locales to minimize image footprint
rm -rf \
  "$WORK_DIR/rootfs/usr/share/doc"/* \
  "$WORK_DIR/rootfs/usr/share/man"/* \
  "$WORK_DIR/rootfs/usr/share/info"/* \
  "$WORK_DIR/rootfs/usr/share/locale"/* \
  2>/dev/null || true

mkdir -p "$OUT_DIR"
bash "$ROOT_DIR/images/scripts/pack-erofs.sh" "$WORK_DIR/rootfs" "$OUT_DIR/base.img" "kwroot" 15

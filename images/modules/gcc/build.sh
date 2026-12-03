#!/usr/bin/env bash
set -euo pipefail

# Build gcc.img (zstd-compressed EROFS OverlayFS delta over /usr from unified debian:13-slim arm64 base)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT_DIR/dist-images}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

BASE_IMAGE="${BASE_IMAGE:-static-unkernel-base:local}"
GCC_IMAGE="static-unkernel-gcc:local"

echo "[gcc/build.sh] Ensuring unified base image '$BASE_IMAGE' exists..."
if ! docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
  docker build --platform=linux/arm64 -t "$BASE_IMAGE" "$ROOT_DIR/images/base"
fi

echo "[gcc/build.sh] Building GCC layer on top of unified base..."
cat <<EOF > "$WORK_DIR/Dockerfile"
FROM ${BASE_IMAGE}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    gdb \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*
EOF

docker build --platform=linux/arm64 -t "$GCC_IMAGE" "$WORK_DIR"

echo "[gcc/build.sh] Exporting base /usr and gcc /usr to compute incremental delta..."
mkdir -p "$WORK_DIR/base-root" "$WORK_DIR/gcc-root" "$WORK_DIR/delta-usr"

BASE_CID=$(docker create --platform=linux/arm64 "$BASE_IMAGE")
GCC_CID=$(docker create --platform=linux/arm64 "$GCC_IMAGE")
trap 'docker rm -f "$BASE_CID" "$GCC_CID" >/dev/null 2>&1 || true; rm -rf "$WORK_DIR"' EXIT

docker export "$BASE_CID" | tar -C "$WORK_DIR/base-root" -xf - usr
docker export "$GCC_CID" | tar -C "$WORK_DIR/gcc-root" -xf - usr

# Copy only files in gcc-root/usr that differ from or are absent in base-root/usr
rsync -aH \
  --compare-dest="$WORK_DIR/base-root/usr/" \
  "$WORK_DIR/gcc-root/usr/" \
  "$WORK_DIR/delta-usr/"

# Trim docs/man/info/locales from delta layer to save download & OPFS space
rm -rf \
  "$WORK_DIR/delta-usr/share/doc" \
  "$WORK_DIR/delta-usr/share/man" \
  "$WORK_DIR/delta-usr/share/info" \
  "$WORK_DIR/delta-usr/share/locale" \
  2>/dev/null || true

# Remove empty directories that already exist identically in base
find "$WORK_DIR/delta-usr" -type d -empty -delete || true

mkdir -p "$OUT_DIR"
bash "$ROOT_DIR/images/scripts/pack-erofs.sh" "$WORK_DIR/delta-usr" "$OUT_DIR/gcc.img" "kwmod_gcc" 15

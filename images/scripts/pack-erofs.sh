#!/usr/bin/env bash
set -euo pipefail

# Pack a directory tree into a zstd-compressed read-only EROFS image (.img).
# unkernel's Linux 7.3+ kernel natively mounts zstd-compressed EROFS (UP and SMP)
# with transparent on-demand page decompression — zero client decompression step
# and 3x-6x smaller download & OPFS storage footprint.
#
# Usage:
#   pack-erofs.sh <source_dir> <output_img> [label] [zstd_level]

SRC_DIR="${1:?Usage: pack-erofs.sh <source_dir> <output_img> [label] [zstd_level]}"
OUT_IMG="${2:?Usage: pack-erofs.sh <source_dir> <output_img> [label] [zstd_level]}"
LABEL="${3:-unkernel_mod}"
ZSTD_LEVEL="${4:-15}"

if [ ! -d "$SRC_DIR" ]; then
  echo "Error: source directory '$SRC_DIR' does not exist." >&2
  exit 1
fi

mkdir -p "$(dirname "$OUT_IMG")"
rm -f "$OUT_IMG"

UNCOMPRESSED_KB=$(du -sk "$SRC_DIR" | awk '{print $1}')
WORKERS="$(nproc 2>/dev/null || echo 2)"

echo "[pack-erofs] Packing '$SRC_DIR' (${UNCOMPRESSED_KB} KiB raw) -> '$OUT_IMG' (zstd level=${ZSTD_LEVEL}, cluster=128KiB, label=${LABEL}, workers=${WORKERS})"

# Note: Do NOT use lz4/lz4hc (unkernel's flat vmalloc fails with ENOMEM on lz4 reads)
# and do NOT combine -Eztailpacking with -Efragments + -C131072.
mkfs.erofs \
  -zzstd,"${ZSTD_LEVEL}" \
  -C131072 \
  -L "$LABEL" \
  --workers="$WORKERS" \
  "$OUT_IMG" \
  "$SRC_DIR"

if command -v fsck.erofs >/dev/null 2>&1; then
  fsck.erofs "$OUT_IMG"
fi

SIZE_BYTES=$(stat -c%s "$OUT_IMG" 2>/dev/null || stat -f%z "$OUT_IMG")
SIZE_MB=$(awk "BEGIN { printf \"%.1f\", ${SIZE_BYTES} / 1048576 }")
RAW_MB=$(awk "BEGIN { printf \"%.1f\", ${UNCOMPRESSED_KB} / 1024 }")
SHA256=$(sha256sum "$OUT_IMG" | awk '{print $1}')

echo "[pack-erofs] Done: $OUT_IMG (${RAW_MB} MiB raw -> ${SIZE_MB} MiB zstd-erofs)"
echo "[pack-erofs] Size: $SIZE_BYTES bytes"
echo "[pack-erofs] SHA-256: $SHA256"

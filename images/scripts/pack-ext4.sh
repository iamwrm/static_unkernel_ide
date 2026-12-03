#!/usr/bin/env bash
set -euo pipefail

# Pack a directory tree into a compact, read-only ext4 image (.img)
# and optionally update manifest.json.
#
# Usage:
#   pack-ext4.sh <source_dir> <output_img> [label] [extra_mb]

SRC_DIR="${1:?Usage: pack-ext4.sh <source_dir> <output_img> [label] [extra_mb]}"
OUT_IMG="${2:?Usage: pack-ext4.sh <source_dir> <output_img> [label] [extra_mb]}"
LABEL="${3:-unkernel_mod}"
EXTRA_MB="${4:-16}"

if [ ! -d "$SRC_DIR" ]; then
  echo "Error: source directory '$SRC_DIR' does not exist." >&2
  exit 1
fi

mkdir -p "$(dirname "$OUT_IMG")"

# Compute apparent size in MiB + ext4 metadata overhead (~15% + EXTRA_MB)
CONTENT_KB=$(du -sk "$SRC_DIR" | awk '{print $1}')
INODE_COUNT=$(find "$SRC_DIR" | wc -l)
OVERHEAD_KB=$(( CONTENT_KB / 6 + EXTRA_MB * 1024 + INODE_COUNT / 2 ))
TOTAL_MB=$(( (CONTENT_KB + OVERHEAD_KB + 1023) / 1024 ))
if [ "$TOTAL_MB" -lt 8 ]; then
  TOTAL_MB=8
fi

echo "[pack-ext4] Packing '$SRC_DIR' (${CONTENT_KB} KiB, ${INODE_COUNT} entries) -> '$OUT_IMG' (${TOTAL_MB} MiB, label=${LABEL})"

rm -f "$OUT_IMG"
truncate -s "${TOTAL_MB}M" "$OUT_IMG"

# Create compact ext4 without journal (read-only image) and populate from directory
mke2fs \
  -t ext4 \
  -L "$LABEL" \
  -O ^has_journal \
  -m 0 \
  -d "$SRC_DIR" \
  -F \
  "$OUT_IMG"

# Shrink to minimum size if e2fsck/resize2fs are available
if command -v e2fsck >/dev/null 2>&1 && command -v resize2fs >/dev/null 2>&1; then
  e2fsck -fy "$OUT_IMG" || true
  resize2fs -M "$OUT_IMG" || true
fi

SIZE_BYTES=$(stat -c%s "$OUT_IMG" 2>/dev/null || stat -f%z "$OUT_IMG")
SHA256=$(sha256sum "$OUT_IMG" | awk '{print $1}')

echo "[pack-ext4] Done: $OUT_IMG"
echo "[pack-ext4] Size: $SIZE_BYTES bytes"
echo "[pack-ext4] SHA-256: $SHA256"

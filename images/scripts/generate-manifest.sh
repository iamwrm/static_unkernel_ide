#!/usr/bin/env bash
set -euo pipefail

# Generate manifest.json for base.img, gcc.img, and lean4.img
# Usage: generate-manifest.sh <dist_images_dir> <base_url> [version] [lean_version]

DIST_DIR="${1:?Usage: generate-manifest.sh <dist_images_dir> <base_url> [version] [lean_version]}"
BASE_URL="${2:?Usage: generate-manifest.sh <dist_images_dir> <base_url> [version] [lean_version]}"
VERSION="${3:-1.0.0}"
LEAN_VERSION="${4:-4.16.0}"

BASE_URL="${BASE_URL%/}"

file_size() {
  if [ -f "$1" ]; then
    stat -c%s "$1" 2>/dev/null || stat -f%z "$1"
  else
    echo 0
  fi
}

file_sha256() {
  if [ -f "$1" ]; then
    sha256sum "$1" | awk '{print $1}'
  else
    echo ""
  fi
}

BASE_SIZE=$(file_size "$DIST_DIR/base.img")
BASE_SHA=$(file_sha256 "$DIST_DIR/base.img")
GCC_SIZE=$(file_size "$DIST_DIR/gcc.img")
GCC_SHA=$(file_sha256 "$DIST_DIR/gcc.img")
LEAN_SIZE=$(file_size "$DIST_DIR/lean4.img")
LEAN_SHA=$(file_sha256 "$DIST_DIR/lean4.img")

cat <<EOF > "$DIST_DIR/manifest.json"
{
  "schemaVersion": 1,
  "generatedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "base": {
    "id": "base",
    "name": "Debian 13 Unified Base (arm64)",
    "version": "${VERSION}",
    "url": "${BASE_URL}/base.img",
    "size": ${BASE_SIZE},
    "sha256": "${BASE_SHA}"
  },
  "modules": [
    {
      "id": "gcc",
      "name": "GCC / G++ / GDB Toolchain",
      "description": "GNU C/C++ compiler, make, and gdb built on the unified Debian 13 arm64 base (OverlayFS over /usr).",
      "version": "${VERSION}",
      "url": "${BASE_URL}/gcc.img",
      "size": ${GCC_SIZE},
      "sha256": "${GCC_SHA}",
      "mountType": "overlay",
      "mountPoint": "/usr",
      "env": {},
      "verifyCmd": "gcc --version | head -n 1"
    },
    {
      "id": "lean4",
      "name": "Lean 4 Theorem Prover",
      "description": "Official Lean ${LEAN_VERSION} linux_aarch64 toolchain (standalone read-only mount at /opt/lean4).",
      "version": "${LEAN_VERSION}",
      "url": "${BASE_URL}/lean4.img",
      "size": ${LEAN_SIZE},
      "sha256": "${LEAN_SHA}",
      "mountType": "opt",
      "mountPoint": "/opt/lean4",
      "env": {
        "PATH": "/opt/lean4/bin:\$PATH"
      },
      "verifyCmd": "lean --version"
    }
  ]
}
EOF

echo "[generate-manifest] Wrote $DIST_DIR/manifest.json"

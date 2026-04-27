#!/usr/bin/env bash
# Updates vendored Bun packages from the upstream oven-sh/bun repo.
# Usage: bun run update-vendor   (or bash scripts/update-vendor.sh)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap "rm -rf $TMP_DIR" EXIT

echo "==> Cloning oven-sh/bun (shallow)..."
git clone --depth 1 https://github.com/oven-sh/bun.git "$TMP_DIR/bun"

cd "$TMP_DIR/bun"
COMMIT=$(git rev-parse HEAD)
cd "$REPO_ROOT"

echo "==> Removing old vendor/..."
rm -rf vendor/bun-debug-adapter-protocol
rm -rf vendor/bun-inspector-protocol

echo "==> Copying fresh packages..."
cp -r "$TMP_DIR/bun/packages/bun-debug-adapter-protocol" vendor/
cp -r "$TMP_DIR/bun/packages/bun-inspector-protocol" vendor/

echo "$COMMIT" > vendor/.bun-commit

echo "==> Done. Vendored from oven-sh/bun @ $COMMIT"
echo "    Review changes with: git diff vendor/"

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for package in plain-printer pretty-printer; do
  tsc -p packages/hacksh/view --jsxImportSource "@hacksh/$package" --outDir "packages/$package/dist"
done

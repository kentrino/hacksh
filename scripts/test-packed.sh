#!/usr/bin/env bash
set -euo pipefail

project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT

pnpm build
pnpm pack --pack-destination "$project"
mv "$project"/hacksh-*.tgz "$project/hacksh.tgz"

# Keep catalog versions and compiler settings, but resolve hacksh from the tarball.
cp pnpm-workspace.yaml "$project/"
mkdir "$project/examples"
# examples/tsconfig.json aliases hacksh to source, bypassing the installed declarations.
cp tsconfig.json "$project/examples/"
cp -R examples/{package.json,src,cli-options.config.json} "$project/examples/"
cd "$project/examples"
npm pkg set 'dependencies.hacksh=file:../hacksh.tgz'
# Resolve like a new consumer. The repository lockfile links hacksh to the workspace root.
pnpm install --no-frozen-lockfile
test -d node_modules/hacksh/dist
# skipLibCheck can hide unresolved internal imports in bundled declarations.
if grep -r -n --include='*.js' --include='*.d.ts' -E "(from|import|require)[[:space:](]*['\"]@hacksh/" node_modules/hacksh/dist/; then
  echo "Internal package reference in published files" >&2
  exit 1
fi
pnpm exec tsc --noEmit
pnpm test
# Exercise native Node TypeScript loading and stream routing without snapshotting text.
for cli in cli-options prompts-cli stdin-forward-cli; do
  node "src/$cli.ts" --help > /dev/null
done
node src/dashboard.ts > artwork.txt 2> diagnostics.txt
grep -q '[░▒▓█]' artwork.txt
grep -q 'Column ' diagnostics.txt
if grep -q 'Column ' artwork.txt || grep -q '[░▒▓█]' diagnostics.txt; then
  echo "Dashboard mixed artwork and diagnostics" >&2
  exit 1
fi

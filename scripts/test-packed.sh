#!/usr/bin/env bash
set -euo pipefail

project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT

pnpm build
pnpm --filter hacksh pack --pack-destination "$project"
mv "$project"/hacksh-*.tgz "$project/hacksh.tgz"

# Keep catalog versions and compiler settings, but resolve hacksh from the tarball.
cp pnpm-workspace.yaml "$project/"
mkdir "$project/examples"
# examples/tsconfig.json aliases hacksh to source, bypassing the installed declarations.
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const root = JSON.parse(readFileSync("tsconfig.json", "utf8"));
  writeFileSync(
    process.argv[1],
    JSON.stringify({ compilerOptions: root.compilerOptions, include: ["src"], exclude: ["node_modules"] }, null, 2) + "\n",
  );
' "$project/examples/tsconfig.json"
cp -R examples/{package.json,src,cli-options.config.json} "$project/examples/"
cd "$project/examples"
npm pkg set 'dependencies.hacksh=file:../hacksh.tgz'
# Resolve like a new consumer. The repository lockfile links hacksh to the workspace package.
pnpm install --no-frozen-lockfile
test -d node_modules/hacksh/dist
test -f node_modules/hacksh/README.md
test -f node_modules/hacksh/LICENSE
# skipLibCheck can hide unresolved internal imports in bundled declarations.
if grep -r -n --include='*.js' --include='*.d.ts' -E "(from|import|require)[[:space:](]*['\"]@hacksh/" node_modules/hacksh/dist/; then
  echo "Internal package reference in published files" >&2
  exit 1
fi
# Non-interactive bundles must not statically import ink or react.
if grep -r -n --include='*.js' --exclude='interactive-*.js' -E "(from|import|require)[[:space:](]*['\"](ink|react)(/|['\"])" node_modules/hacksh/dist/; then
  echo "Unexpected ink/react import in non-interactive bundle" >&2
  exit 1
fi
pnpm exec tsc --noEmit
pnpm test
# Verify packed HackshError narrowing and shared constructor identity across entry points.
node --input-type=module -e '
  import assert from "node:assert/strict";
  import { defineCommand, HackshError } from "hacksh";
  import { createPrettyPrinter } from "hacksh/printer";
  import { runTestCommand } from "hacksh/testing";

  const cli = defineCommand({
    name: "packed-check",
    subCommands: {
      ok: defineCommand({ run: () => 0 }),
    },
  });
  const missing = await runTestCommand(cli, ["unknown"]);
  assert.equal(missing.exitCode, 2);
  assert.ok(missing.error instanceof HackshError, "testing entry point shares HackshError");
  assert.equal(missing.error.detail.kind, "usage");
  assert.equal(missing.error.detail.reason, "unknown-command");

  const stdout = [];
  const pretty = createPrettyPrinter({
    color: false,
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: { write: () => {} },
  });
  const exitErr = new HackshError("stopped", { kind: "exit", exitCode: 7 });
  await pretty.print({ type: "output", kind: "json", data: exitErr });
  const parsed = JSON.parse(stdout.join(""));
  assert.equal(parsed.kind, "exit", "printer entry point shares HackshError");
  assert.equal(parsed.exitCode, 7);
'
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

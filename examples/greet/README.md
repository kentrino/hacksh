# hacksh-greet (packable CLI example)

Minimal Node.js CLI package demonstrating how to structure, test, pack, and locally install an npm
`bin` package built on `hacksh`.

The repository uses this example in `pnpm test:packed`. It packs `greet`, installs
the tarball in a separate temporary project, and runs the installed `hacksh-greet`
executable against the locally packed version of `hacksh`.

## Requirements

- **Node.js**: `>=22.18.0` (ESM `"type": "module"`, no build step required).
- **Executable permissions**: `bin/hacksh-greet.js` starts with `#!/usr/bin/env node` and must keep
  its executable mode (`chmod +x bin/hacksh-greet.js`) so npm/pnpm links it cleanly into
  `node_modules/.bin`.

## Package layout

- `bin/hacksh-greet.js` — executable entrypoint with `#!/usr/bin/env node` calling `runMain`.
- `src/command.js` — command definition using `defineCommand`, `HackshError`, `version: "auto"`,
  and Zod 4 argument validation.
- `test/command.test.js` — unit tests using `node:test` and `hacksh/testing` (`runTestCommand`).
- `package.json` — declares `bin`, `files` (`["bin", "src"]`, omitting `test/`), `engines`, and
  runtime dependencies (`hacksh` and `zod`).

## 1. Run

From the repository root, build `hacksh` first (`pnpm build`) so the local workspace package is
available to Node, then run the CLI:

```sh
node examples/greet/bin/hacksh-greet.js --help
node examples/greet/bin/hacksh-greet.js World --greeting Hi --repeat 2
node examples/greet/bin/hacksh-greet.js World --json
```

Or run the executable directly from `examples/greet`:

```sh
cd examples/greet
chmod +x bin/hacksh-greet.js
./bin/hacksh-greet.js World
```

## 2. Test

Run the unit tests using Node's built-in test runner and `hacksh/testing`:

```sh
cd examples/greet
pnpm test
# or: node --test
```

## 3. Pack

Create a distributable npm tarball (no npm publish or GitHub auth required):

```sh
cd examples/greet
pnpm pack
# produces hacksh-greet-0.1.0.tgz containing bin/, src/, package.json, and README.md
```

Verify the archive contents:

```sh
tar -tzf hacksh-greet-0.1.0.tgz
```

## 4. Local install and verify the `bin`

Install the packed tarball into a separate temporary project outside this workspace and run the
installed binary. When testing against a locally built `hacksh` tarball, override `hacksh` to point
to that tarball:

```sh
pnpm build
tmp=$(mktemp -d)
pnpm --filter hacksh pack --pack-destination "$tmp"
pnpm --dir examples/greet pack --pack-destination "$tmp"

cd "$tmp"
mv hacksh-[0-9]*.tgz hacksh.tgz
mv hacksh-greet-*.tgz hacksh-greet.tgz

cat > package.json <<'EOF'
{
  "name": "local-consumer",
  "private": true,
  "type": "module",
  "dependencies": {
    "hacksh-greet": "file:./hacksh-greet.tgz"
  }
}
EOF

cat > pnpm-workspace.yaml <<'EOF'
overrides:
  hacksh: file:./hacksh.tgz
EOF

pnpm install --no-frozen-lockfile
pnpm exec hacksh-greet --help
pnpm exec hacksh-greet --version
pnpm exec hacksh-greet World --greeting Hi --repeat 2
pnpm exec hacksh-greet World --json
```

`pnpm test:packed` at the repository root automates this flow in CI, verifying `--help`,
`--version`, valid input, and error input (exit codes `0`, `1`, and `2`).

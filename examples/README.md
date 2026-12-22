# hacksh examples

Use Node.js 22.18 or later and run `pnpm build` at the repository root.

## Features

Run `pnpm --dir examples/features start --help` to list the available commands.
Each subcommand demonstrates one API. Add `--help` after its name to inspect its options.

```sh
pnpm --dir examples/features start types large a.txt b.txt -c 2 --no-overwrite --tag v1 --tag latest --filter '{"region":"us-east"}' --labels '{"team":"cli"}'
FEATURES_META_DERIVED=from-env pnpm --dir examples/features start explain -- meta demo -x direct
pnpm --dir examples/features start log --delay-ms 300 --countdown 0 --fail
pnpm --dir examples/features start terminal-ui package.json
pnpm --dir examples/features start --dry-run exec
pnpm --dir examples/features start exec --stream-output --allow-fail
pnpm --dir examples/features start --profile prod output --format json
pnpm --dir examples/features start --ascii wait --duration-ms 150
pnpm --dir examples/features start autocomplete
printf '{"name":"alpha","count":1}\n{"name":"beta"}\n' | pnpm --dir examples/features start read-json-lines
pnpm --dir examples/features start allow-unknown-args -p demo --extra pos -- --raw-flag value
pnpm --dir examples/features start --events allow-unknown-args -- --raw-flag
```

Run `pnpm --dir examples/features start context` to print the Node.js version.
The [helper](./features/src/commands/context.ts) uses [`getContext()`](../docs/features/context.md)
to run Node with the command's `exec` and log progress under the `runtime` category
set by `withContext`.

The root flags `--ascii` and `--events` select a printer. Event JSON takes precedence
when both are enabled. Use `-P` for the root profile and `-p` for the forwarding prefix.

## Preview

```sh
pnpm --dir examples/preview start list
pnpm --dir examples/preview start config show
pnpm --dir examples/preview start render
pnpm --dir examples/preview start render -y -n Dawn
pnpm --dir examples/preview start render --fail
pnpm --dir examples/preview start dashboard
pnpm --dir examples/preview start configure
pnpm --dir examples/preview start release
```

`render` prompts for a palette, location and scene name. Press Enter at the
confirmation to draw the aurora on stdout, or choose No to cancel.
Use `--name` to skip the name prompt, `-y` for defaults or
`--fail` to inspect child process diagnostics. `configure` walks through runtime,
environment, release tag and confirmation prompts. `release` simulates checks and
publishing with a local child process. These demos do not publish or save anything.

`dashboard` samples an aurora locally and shows it for 15 seconds in a terminal.
Press **v** for debug messages, **o** to toggle the artwork, **Tab** to select a
panel, **Page Up** for earlier child output and **End** for the latest lines.
Click a panel header to toggle it. Set `NO_COLOR=1` for monochrome art.
Piping to `cat` skips the pause and separates artwork on stdout from diagnostics on stderr.

## Greet

[`greet`](./greet/README.md) demonstrates how to distribute a Node.js CLI as an npm
package. The `pnpm test:packed` integration test packs this example, installs the
tarball in a separate temporary project, and checks the installed `hacksh-greet`
executable, including its help, version, output, and exit codes.

```sh
node examples/greet/bin/hacksh-greet.js --help
node examples/greet/bin/hacksh-greet.js World --greeting Hi --repeat 2
(cd examples/greet && node --test)
pnpm --dir examples/greet pack
```

## Tests

Run `pnpm exec vp test examples scripts/greet.test.ts` from the repository root to
test against source. Run `pnpm test:packed` to repeat the tests against the packed
`hacksh` dependency and verify the installed CLI.

# hacksh Examples

Each example is a CLI using the public `hacksh`, `hacksh/printer`, and `hacksh/testing` entry points. Subcommands are named after the CLI options and APIs they demonstrate.

This directory is a private `pnpm` workspace package (`hacksh-examples`) that depends on `hacksh` via `workspace:*`, mirroring an external consumer.

Run `vp test examples` from the repository root to test the examples against source.
CI repeats the same tests in a temporary project with the packed tarball installed
and type-checks the examples without source aliases. Run `pnpm test:packed` from
the repository root to repeat these checks locally.

Running `pnpm test` inside `examples/` uses the workspace package in `dist/`.
Run `vp pack` from the repository root before that or before invoking an individual CLI directly with Node.js (>= 22.18).

## Files

| File                                                     | Coverage                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`src/cli-options.ts`](./src/cli-options.ts)             | Root options (`rootArgs`), `version`, `subCommands`, `hidden: true`, `defineCommandWith`, argument types (`types`), metadata (`meta`), `config` + `explainCommand` + `describeCommandTree` (`explain`), `exec` (`exec`), `logger` + `output` + `paths` (`log-output`), and error/exit handling (`errors`) |
| [`cli-options.config.json`](./cli-options.config.json)   | Config fixture loaded by `src/cli-options.ts` (`profile`, `meta.derived`, `auth.token`)                                                                                                                                                                                                                   |
| [`src/prompts-cli.ts`](./src/prompts-cli.ts)             | `prompt.autocomplete`, `prompt.select`, `prompt.text`, `prompt.confirm`, `ctx.wait` (`end: "vanish"`), `exec` with inherited stdio, and `createPrettyPrinter({ symbols: "ascii" })`                                                                                                                       |
| [`src/stdin-forward-cli.ts`](./src/stdin-forward-cli.ts) | `stdin.readText`, `stdin.readLines`, `stdin.readJson`, `stdin.readJsonLines`, `allowUnknownArgs: true`, `rawArgs.unknown`, `rawArgs.passthrough` (`--`), and custom `Printer` + `eventStream`                                                                                                             |
| [`src/examples.test.ts`](./src/examples.test.ts)         | Testing commands with `runTestCommand`, `createStubExec`, `createStubPrompter`, and `createStubStdin`                                                                                                                                                                                                     |

## Aurora preview

Run `pnpm build` at the repository root after changing hacksh. Compare the generated
help at each level of the same mock CLI:

```sh
pnpm --dir examples preview --help
pnpm --dir examples preview render --help
pnpm --dir examples preview config --help
pnpm --dir examples preview config show --help
```

Run `pnpm --dir examples preview render` to choose a palette, location and scene
name. Use `render -y -n Dawn` for a non-interactive render or `render --fail`
to see a child process fail with sample settings. The local simulation writes
no files. Use `list` for locations and `config show` for the defaults.

## Dashboard

Run `pnpm --dir examples dashboard` from the repository root in a terminal with a
256-color palette. The demo samples an aurora with a local Node.js child process
using only arithmetic. It makes no network requests or file changes.

After the aurora appears, you have 15 seconds to explore. Press **v** to reveal the
debug messages, **o** to hide or show the artwork, and **Tab** to select a panel.
Use **Page Up** to scroll back through the child process output and **End** to
return to the latest lines. You can also click either panel header to toggle it.

When the dashboard closes, the artwork is written to stdout. Set `NO_COLOR=1` to
see the block art in monochrome. With `pnpm --dir examples dashboard | cat`, the
artwork is plain text, diagnostics go to stderr, and the demo skips the 15-second
pause.

## Try it

```sh
# 1. Options, metadata, config, provenance, exec, logging, and errors
node examples/src/cli-options.ts --help
node examples/src/cli-options.ts types large a.txt b.txt -c 2 --no-overwrite --tag v1 --tag latest --filter '{"region":"us-east"}' --labels '{"team":"cli"}'
node examples/src/cli-options.ts meta --help
CLI_OPTIONS_META_DERIVED=from-env node examples/src/cli-options.ts explain -- meta top-secret -x direct
node examples/src/cli-options.ts explain --tree
node examples/src/cli-options.ts --dry-run exec --secret my-token
node examples/src/cli-options.ts exec --secret my-token --stream-output --allow-fail
node examples/src/cli-options.ts -v log-output --format json
node examples/src/cli-options.ts hidden

# 2. Interactive prompts and spinners (run in a TTY for input prompts; wait works anywhere)
node examples/src/prompts-cli.ts --help
node examples/src/prompts-cli.ts --ascii wait --duration-ms 150
node examples/src/prompts-cli.ts all
node examples/src/prompts-cli.ts release

# 3. Stdin readers, unknown/passthrough forwarding, and custom Printer events
printf '{"name":"alpha","count":1}\n{"name":"beta"}\n' | node examples/src/stdin-forward-cli.ts read-json-lines
node examples/src/stdin-forward-cli.ts allow-unknown-args -p demo --extra pos -- --raw-flag value
node examples/src/stdin-forward-cli.ts --events allow-unknown-args -- --raw-flag

# 4. Run the testing example
vp test examples
```

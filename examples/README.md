# hacksh Examples

Each example is a self-contained single-file CLI using the public `hacksh`, `hacksh/printer`, and `hacksh/testing` entry points. Subcommands are named after the CLI options and APIs they demonstrate.

This directory is a private `pnpm` workspace package (`hacksh-examples`) that depends on `hacksh` via `workspace:*`, mirroring an external consumer.

Run `vp pack` once if `dist/` has not been built yet, then run any example with `pnpm --filter hacksh-examples` or directly with Node.js (>= 22.18):

## Files

| File                                                     | Coverage                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`src/cli-options.ts`](./src/cli-options.ts)             | Root options (`rootArgs`), `version`, `subCommands`, `hidden: true`, `defineCommandWith`, argument types (`types`), metadata (`meta`), `config` + `explainCommand` + `describeCommandTree` (`explain`), `exec` (`exec`), `logger` + `output` + `paths` (`log-output`), and error/exit handling (`errors`) |
| [`cli-options.config.json`](./cli-options.config.json)   | Config fixture loaded by `src/cli-options.ts` (`profile`, `meta.derived`, `auth.token`)                                                                                                                                                                                                                   |
| [`src/prompts-cli.ts`](./src/prompts-cli.ts)             | `prompt.autocomplete`, `prompt.select`, `prompt.text`, `prompt.confirm`, `prompt.wait` (`end: "vanish"`), and `createPrettyPrinter({ symbols: "ascii" })`                                                                                                                                                 |
| [`src/stdin-forward-cli.ts`](./src/stdin-forward-cli.ts) | `stdin.readText`, `stdin.readLines`, `stdin.readJson`, `stdin.readJsonLines`, `allowUnknownArgs: true`, `input.unknown`, `input.passthrough` (`--`), and custom `Printer` + `eventStream`                                                                                                                 |
| [`src/examples.test.ts`](./src/examples.test.ts)         | Testing commands with `runTestCommand`, `createStubExec`, `createStubPrompter`, and `createStubStdin`                                                                                                                                                                                                     |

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

# 3. Stdin readers, unknown/passthrough forwarding, and custom Printer events
printf '{"name":"alpha","count":1}\n{"name":"beta"}\n' | node examples/src/stdin-forward-cli.ts read-json-lines
node examples/src/stdin-forward-cli.ts allow-unknown-args -p demo --extra pos -- --raw-flag value
node examples/src/stdin-forward-cli.ts --events allow-unknown-args -- --raw-flag

# 4. Run the testing example
pnpm --filter hacksh-examples test
# or: node --test examples/src/examples.test.ts
```

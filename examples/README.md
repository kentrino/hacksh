# hacksh examples

Build the workspace with `pnpm build` at the repository root. Run these two CLIs
with Node.js 22.18 or later.

- `pnpm --dir examples features --help` lists small commands for trying one API at a time.
- `pnpm --dir examples preview --help` opens the help for a simulated aurora preview application.

## Features

Each command works independently. Add `--help` after any subcommand to inspect its options.

| Command                                                   | What to try                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `types`                                                   | Parse typed options and positional arguments                                                           |
| `meta`                                                    | Resolve option metadata from flags, environment variables and [project config](./features.config.json) |
| `explain`                                                 | Inspect the source of each argument after `--`                                                         |
| `tree`                                                    | Print the command tree as JSON                                                                         |
| `exec`                                                    | Run a child with argument redaction, dry-run or failure handling                                       |
| `log`                                                     | Emit structured logs                                                                                   |
| `output`                                                  | Choose text or JSON output                                                                             |
| `paths`                                                   | Inspect application directories                                                                        |
| `data`                                                    | Read typed invocation data                                                                             |
| `errors`                                                  | Observe error and exit-code handling                                                                   |
| `hidden`                                                  | Run a command omitted from help                                                                        |
| `autocomplete`, `select`, `text`, `confirm`               | Try each prompt in a terminal                                                                          |
| `wait`                                                    | Compare a temporary spinner with a persistent result                                                   |
| `read-text`, `read-lines`, `read-json`, `read-json-lines` | Read piped input                                                                                       |
| `allow-unknown-args`                                      | Compare unknown arguments with passthrough arguments                                                   |

```sh
node examples/src/features.ts types large a.txt b.txt -c 2 --no-overwrite --tag v1 --tag latest --filter '{"region":"us-east"}' --labels '{"team":"cli"}'
FEATURES_META_DERIVED=from-env node examples/src/features.ts explain -- meta demo -x direct
node examples/src/features.ts --dry-run exec
node examples/src/features.ts exec --stream-output --allow-fail
node examples/src/features.ts --profile prod output --format json
node examples/src/features.ts --ascii wait --duration-ms 150
node examples/src/features.ts autocomplete
printf '{"name":"alpha","count":1}\n{"name":"beta"}\n' | node examples/src/features.ts read-json-lines
node examples/src/features.ts allow-unknown-args -p demo --extra pos -- --raw-flag value
node examples/src/features.ts --events allow-unknown-args -- --raw-flag
```

The root flags `--ascii` and `--events` select a printer. Event JSON takes precedence
when both are enabled. Use `-P` for the root profile and `-p` for the forwarding prefix.

## Preview

```sh
pnpm --dir examples preview list
pnpm --dir examples preview config show
pnpm --dir examples preview render
pnpm --dir examples preview render -y -n Dawn
pnpm --dir examples preview render --fail
pnpm --dir examples preview dashboard
pnpm --dir examples preview configure
pnpm --dir examples preview release
```

`render` prompts for a palette, location and scene name. Use `-y` for defaults or
`--fail` to inspect child process diagnostics. `configure` walks through runtime,
environment, release tag and confirmation prompts. `release` simulates checks and
publishing with a local child process. These demos do not publish or save anything.

`dashboard` samples an aurora locally and shows it for 15 seconds in a terminal.
Press **v** for debug messages, **o** to toggle the artwork, **Tab** to select a
panel, **Page Up** for earlier child output and **End** for the latest lines.
Click a panel header to toggle it. Set `NO_COLOR=1` for monochrome art.
Piping to `cat` skips the pause and separates artwork on stdout from diagnostics on stderr.

## Packable CLI

[`examples/packable-cli`](./packable-cli/README.md) is a minimal Node.js `bin` package (`hacksh-greet`) showing how to go from a runnable command to `node --test` (using `hacksh/testing`), `pnpm pack`, and local installation into an outside project. It requires Node.js 22.18 or later and executable permissions on `bin/hacksh-greet.js` (`chmod +x bin/hacksh-greet.js`).

```sh
node examples/packable-cli/bin/hacksh-greet.js --help
node examples/packable-cli/bin/hacksh-greet.js World --greeting Hi --repeat 2
(cd examples/packable-cli && node --test)
pnpm --dir examples/packable-cli pack
```

## Tests

Run `vp test examples` from the repository root to test against source. The tests
exercise the CLIs with stubs from `hacksh/testing`, in real PTYs, and via `node --test`
for `packable-cli`.
Run `pnpm test:packed` to install the `hacksh` tarball in a temporary workspace, check its
public types, repeat the tests against the installed package, and pack and install
`examples/packable-cli` into an outside temporary project to verify its installed `bin`.

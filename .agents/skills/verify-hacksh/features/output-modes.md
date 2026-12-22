# Output

Each invocation resolves one terminal mode before routing. A non-empty `CI` value turns color and interaction off without changing the renderer. The built-in renderer writes help, version, and command results to stdout. It writes logs, errors, and `exec` events to stderr.

For wrappers, `resolveTerminalMode({ env, stdinIsTTY, stdoutIsTTY, stderrIsTTY })` from `hacksh/printer` returns the `TerminalMode` with `interactive` and per-stream `color` flags.

Import `Printer`, `PrintEvent`, `LogRecord`, and `HackshErrorSummary` from `hacksh/printer`. If you need to name types shared with command APIs, import logging destinations, `LogLevel`, usage summaries, and validation details from `hacksh`.

`output.json(value)` sends an `output` event with `kind: "json"` to the invocation's `Printer`. The built-in renderer writes the indented value to stdout without an event envelope, including under `CI` and when stdout is not a TTY.

## Sub-features

- `command-ui` checks prompt input under both Plain and Pretty.

- `mode-text` renders marks and the `│` continuation bar.
- `mode-ci` keeps that text uncolored and non-interactive when `CI` is non-empty.
- `mode-streams` routes results to stdout and logs to stderr.
- `mode-color` uses ANSI color per stream when that stream is a TTY, `CI` is unset or empty, and `NO_COLOR` is empty or absent.
- `mode-json-value` writes raw indented JSON from `output.json`.

## How to get to it (user POV)

- Run any command normally.
- Run with `CI=1` in the environment.
- Run in a terminal with and without `NO_COLOR`.

## Driving it with drive.mjs

Preconditions:

- Baseline from the index.

- **Text logs.** Run `D --label levels --expect-code 0 -- CLI levels`. stdout is empty. stderr contains the eight log messages (trace, debug, info, warning, error, fatal, step, success) and does not contain `{"type":`.
- **CI text.** Run `D --label levels-ci --env CI=1 --expect-code 0 -- CLI levels`. The same messages appear, with no ANSI and no `{"type":` line.
- **Help and errors.** Run `CLI --help` and `CLI deploy cli` with `CI=1`. Help is uncolored usage text on stdout. The validation failure is uncolored text on stderr and includes the rejected argument and usage.
- **Color.** Drive `levels` through `--pty` with a steps file containing only a comment, once without `NO_COLOR` and once with `--env NO_COLOR=1`. Only the first transcript contains `ESC[`. Repeat the first drive with `--env CI=1`. That transcript has no `ESC[`.

## Gotchas

- The helper strips `CI` and `NO_COLOR` from your shell. A proof that depends on them must pass them with `--env`.
- Piping does not select another renderer. `CI` only changes color and interaction.
- In a PTY, stdout and stderr merge, so stream routing can only be proven without `--pty`.

## Command UI selection

From the repository root, use a fresh run name and drive both UIs.

```sh
RUN=command-ui-check
DIR=verify-hacksh.local/scratch/$RUN
mkdir -p "$DIR"
sed 's|"../|"../../../packages/hacksh/src/|g' packages/hacksh/src/fixtures/command-ui.ts > "$DIR/cli.ts"
printf '%s\n' 'expect Name?' 'send pvo\r' > "$DIR/steps"
for kind in plain pretty; do
  if [ "$kind" = plain ]; then set -- --env PLAIN=1; else set -- --unset PLAIN; fi
  node .agents/skills/verify-hacksh/scripts/drive.mjs --run "$RUN" --label "$kind" \
    --env NO_COLOR=1 "$@" --pty "$DIR/steps" --expect-code 0 -- "$DIR/cli.ts"
done
```

Check for `?  Name?` in Plain and `▸ Name?` in Pretty. Both runs should print
`saved pvo` once and exit 0. While the prompt owns input, `p`, `v`, and `o`
must enter text even though they normally control the live view.

## Live tasks and raw writes

Use `packages/hacksh/src/fixtures/ui-live.ts` as the scratch consumer, adjusting
its UI import to `../../../packages/hacksh/src/ui.ts`. Run with `--env NO_COLOR=1`
and `--expect-code 0` in a PTY. Wait for `building files`, send `p`, wait for
`[Build › Compile] building files`, then send `n`. The final screen should
retain the raw lines `before` and `between`, the suspended program's output
`suspended`, and exactly one `result`. The task history clears on flush.

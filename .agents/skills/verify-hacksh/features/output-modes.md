# Output

Each invocation resolves one output mode before routing. The built-in renderer writes text. A non-empty `CI` value turns color and interaction off. It does not switch the renderer to NDJSON. Help, version, and `output` calls go to stdout. Every log level, errors, and `exec` events go to stderr.

`output.json(value)` writes indented JSON to stdout. It does not wrap the value in a `PrintEvent`, including under `CI` and when stdout is not a TTY. A custom `printer` still receives typed `PrintEvent` values.

## Sub-features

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

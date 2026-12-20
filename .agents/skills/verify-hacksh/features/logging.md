# Logging

Every `run` receives a `logger` with `trace`, `debug`, `info`, `warn`, `error`, `fatal`, plus `step` and `success` kinds. By default, the logger sends all levels to the invocation's `Printer` as `log` events. The built-in renderer writes them to stderr. `with` binds properties, `getChild` appends a category segment, and `{name}` placeholders interpolate properties.

By default, `runMain` reports a thrown `HackshError` as an `error` event, except for a `HackshExitError` with no message. The exit status is 2 for usage or validation errors, 130 for prompt cancellation, and 1 for other `HackshError` instances unless `HackshExitError` supplies its own exit code. For code 0, `runMain` lets the process finish naturally whether the handler returns 0 or throws `HackshExitError(0)`. Other thrown values cause `runMain` to reject without automatic reporting or exit.

## Sub-features

- `log-levels` shows info and higher by default. Use `DEMO_LOG_LEVEL=trace` for all eight level/kind combinations.
- `log-tree` groups concurrent `logger.group(name).step(name, fn)` calls. Keep the handler alive while testing. Check paths and completion order on stderr with pipes. In a PTY, click completed branches, press `p` to switch to chronological lines, and press `v` to reveal earlier trace and debug records. Check that a prompt accepts both letters and the previous view resumes. An explicit level stays fixed.
- `log-properties` prints bound and per-call properties under the message.
- `log-placeholders` interpolates `{target}`; unknown placeholders stay literal.
- `log-category` shows `[root:sub:child]`.
- `log-runtime-error` reports a thrown `HackshError` with its message and enumerable properties.
- `error-boundary` treats numeric return values as exit codes and rethrows unexpected exceptions after draining output and releasing signal listeners.

## How to get to it (user POV)

- Run a command whose `run` logs: `demo levels`, `demo deploy api`.
- Run a command that throws: `demo explode`.

## Driving it with drive.mjs

Preconditions:

- Baseline from the index.

- **Pretty levels.** Run `D --label levels-pretty --env NO_COLOR=1 --expect-code 0 -- CLI levels`. stdout is empty; stderr has every level, including `▲  [demo:levels] warning` and the step and success lines.
- **Runtime log level.** Run `D --label levels-warn --env DEMO_LOG_LEVEL=warn --expect-code 0 -- CLI levels`. stderr includes warning, error, and fatal records but no lower levels. Repeat with `DEMO_LOG_LEVEL=` and expect all levels. Repeat with `DEMO_LOG_LEVEL=verbose` and `--expect-code 2`. stderr names `DEMO_LOG_LEVEL`, the invalid value, and the expected levels without printing `USAGE`. A custom printer receives an `error` event with `reason: "invalid-environment"` unless `onError` handles the error.
- **Properties and placeholders.** Run the `deploy` drive from [Arguments and help](./arguments-and-help.md). stderr shows `◇  [demo:deploy] Deploying api to production` followed by `│    env: production` and `│    target: api`, and `[demo:deploy:upload] Uploaded 1 files` with `files: 1`, and the `▲` dry-run warning.
- **Runtime error.** Run `D --label explode-ci --env CI=1 --expect-code 1 -- CLI explode`. stderr is uncolored text containing `runtime exploded` and `E_RUNTIME`, with no `{"type":` line.
- **Unexpected error.** Change the `explode` handler to throw `new TypeError("implementation bug")`. Repeat the drive. The unhandled rejection makes Node exit 1 with its own diagnostic. If testing a custom `Printer`, check that it receives no `error` event. Adding `onError` must not intercept this error.
- **Custom failure status.** Throw `new HackshExitError(7, "chosen failure")` from the handler (import `HackshExitError` from hacksh). Drive with `--expect-code 7`; stderr reports the message. An `onError` callback replaces that display, but the exit status stays 7.
- **Silent success.** Return `0` without logging or writing output, then repeat with a void handler. Drive with `--expect-code 0` and check that stdout and stderr are empty. If testing a custom `Printer`, check that it receives no events.
- **Natural exit.** Schedule a timer that prints `completed` from the handler, then return `0`. Repeat with `throw new HackshExitError(0)` in place of `return 0`. Drive both with `--expect-code 0` and check that stdout contains `completed` and stderr is empty.

## Gotchas

- Logger calls are not awaited but are drained before exit; a proof that a log appears must read the final transcript, not race the process.
- When comparing captured `LogRecord` values, check `timestamp` separately because it varies between invocations.

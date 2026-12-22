# Cancellation and exit status

Handlers return `number | void | Promise<number | void>`. A returned integer from 0 through 255
is the exit code; `undefined` (including a handler with no return) means 0. Other values, including
fractions, `NaN`, infinities, out-of-range numbers, and non-numbers, cause a `TypeError`: a
programmer error that `runCommand` rejects with and never passes to `onError`.
`runCommand` always returns `Promise<number>`: it resolves to the selected handler's exit code,
0 for help or version, or the exit code of a reported `HackshError` (see below). It rejects with
other thrown values unchanged. It does not print return values or exit the process.

```ts
const health = defineCommand({
  name: "health",
  async run({ signal }) {
    const response = await fetch("https://example.com/health", { signal });
    return response.ok ? 0 : 2;
  },
});

const exitCode = await runCommand(health, []); // number
```

`runMain` drains output before applying the exit code. For 0 it sets `process.exitCode = 0`
and lets the process finish naturally, whether the handler returns 0 or throws
`new HackshError("", { kind: "exit", exitCode: 0 })`. For a nonzero code it calls `process.exit(code)`.
Returning a nonzero code does not report an error or call `onError`.
Invalid returns cause a `TypeError`. `runCommand` rejects with it; `runMain` reports it as an
unexpected error and exits with 1 (see below).

Every `run` context has a `signal`, an `AbortSignal` for that invocation. `exec` calls and prompts
already follow it; pass it to `fetch` and other APIs that accept one. Cancellation is cooperative:
hacksh does not stop code that ignores the signal.

```ts
import { defineCommand, HackshError, runCommand } from "hacksh";

const check = defineCommand({
  name: "check",
  async run({ signal }) {
    const response = await fetch("https://example.com/health", { signal });
    if (!response.ok) {
      throw new HackshError(`Health check returned ${response.status}`, {
        kind: "exit",
        exitCode: 2,
      });
    }
  },
});

const controller = new AbortController();
await runCommand(check, [], { signal: controller.signal });
```

`runCommand` accepts a `signal` option and never listens for process signals or exits. If that
signal is already aborted, `runCommand` rejects with its reason without calling `run`; aborting it
later aborts the context's `signal`.

`runMain` listens for `SIGINT` and `SIGTERM` while it runs and removes those listeners before it
returns or exits. The first signal aborts the invocation with an `AbortError` named after the
signal. When `run` returns, throws a `HackshError`, or rejects with that exact signal reason,
output is drained and the process exits with 130 for `SIGINT` or 143 for `SIGTERM`. An unrelated
exception thrown after the signal is reported as an unexpected error and the process still exits
with the signal's status. Output failures still reject instead of being converted to a signal exit.
A second signal while the invocation is pending exits immediately with that signal's status.

Alternatively, throw `new HackshError(message, { kind: "exit", exitCode })` to choose an exit status from 0 to 255.
`runMain` prints a non-empty message as an ordinary CLI error and prints nothing when the message
is empty (`""`). If provided, `onError` receives the error instead of the default reporting.
`runCommand` reports it the same way and resolves to its exit code instead of exiting.

`runMain` exits with, and `runCommand` resolves to, 2 for `usage` and `validation` errors,
2 for a `stdin` error with reason `tty`, 130 for a cancelled prompt,
and 1 for other `HackshError` instances, including the other stdin reasons. For
example, running a root that has subcommands but no `run` without arguments reports a
`missing-command` error with usage and gives 2.

`runMain` also handles values that are not `HackshError`: a plain `throw new Error("boom")`, an
invalid return such as `300`, a `TypeError` from an invalid command tree or option, and thrown
non-Error values. It prints an error event whose summary has `kind: "unexpected"` and only the
error's `name` and `message` (`■  boom` in the built-in renderer), then exits with 1. `onError`
does not receive these errors. The stack follows as a `debug` log record with the error summary in
its `error` property, so the default `info` level hides it. Set `<CLI_NAME>_LOG_LEVEL=debug`, pass
`logLevel: "debug"`, or write a log file to see it. `runCommand` still rejects with these values.

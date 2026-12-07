---
title: runMain prints a raw Node stack trace for invalid exit codes and ordinary errors
theme: reliable-invocation
---

# Problem

When `run` returns a number outside 0–255, `executeCommand` throws `TypeError("Exit code must be an integer from 0 to 255")`. `runMain` rethrows anything that is not a `HackshError`, so the CLI user sees Node's uncaught-exception output with a full stack trace and exit code 1. A plain `throw new Error("boom")` from `run` behaves the same way.

The invalid exit code is a mistake hacksh detects itself, yet it surfaces as a crash instead of a formatted error. For ordinary errors, `HackshError` is rendered as `■ message` while every other error is dumped as a stack trace, and the command author cannot tell from the API which one a user will see.

After this is resolved, every failure that reaches `runMain` produces a predictable, formatted report and exit code, and stack traces appear only when requested.

# Rules

- An out-of-range exit code from `run` is reported through the printer like other hacksh errors, not as an uncaught exception.
- The exit code for unexpected errors is fixed and documented.
- Diagnostic detail (the stack) remains available to the author on request.

# Open Decisions

- Whether `runMain` formats all unknown errors or only the ones hacksh raises itself (the invalid exit code).
- How stacks are requested (for example `<CLI_NAME>_LOG_LEVEL=debug`, or `onError`).
- Whether to narrow the `run` return type so out-of-range literals fail at compile time.

# Related Files

- `src/run.ts` — exit-code validation in `executeCommand`, rethrow in `runMain`
- `src/command-error.ts` — `reportCommandError`
- `README.md` — `runMain` error handling, cancellation and exit status

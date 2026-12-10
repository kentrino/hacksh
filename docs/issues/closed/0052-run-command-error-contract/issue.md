---
title: runCommand and runTestCommand disagree on how command errors are returned
theme: natural-api
---

# Problem

`runCommand(root, argv, options)` returns `Promise<number>` and accepts a `printer`, but every `HackshError` (including usage errors such as `No command specified` and ``Unknown command `nope` ``) rejects the promise and never reaches the printer. Only `runMain` converts errors into an exit code and reports them. `runTestCommand`, which wraps `runCommand`, catches `HackshError`, reports it through its printer, and returns `{ exitCode, events }`.

So the same invocation yields exit code 2 under `runTestCommand` and `runMain`, but a rejection under `runCommand`. A caller who sees `Promise<number>` plus `printer` naturally expects `runCommand(main, ["nope"], { printer })` to report the error and resolve to `2`.

The README also says `runCommand` normalizes "execution without a handler" to 0 (`README.md`, the `runCommand` paragraph in the composition section), but a command without `run` rejects with `HackshUsageError` (`missing-command`).

After this is resolved, the programmatic entry points share one error contract that can be predicted from their signatures, and the README matches the implementation.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                                   | Expected                                                                        | Actual                                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `const code = await runCommand(main, ["nope"], { printer })` | resolves to `2` and sends an error event to `printer`, as with `runTestCommand` | rejects with `HackshUsageError` (`unknown-command`); `printer` receives nothing |
| `runCommand(main, [])` on a root without `run`               | prints help and resolves to `2`, or resolves to `0` as the README says          | rejects with `HackshUsageError` (`missing-command`)                             |

# Rules

- `runCommand`, `runTestCommand`, and `runMain` convert the same `HackshError` to the same exit code.
- Callers that need the raw error keep a typed way to get it, without matching message strings.
- Fix the README sentence about handler-less execution in the same change.

# Open Decisions

- Whether `runCommand` reports `HackshError` through the printer and resolves to an exit code (with an opt-in for rejection), or keeps rejecting and the name or return type makes that explicit.
- Whether the error-to-exit-code conversion moves into `runCommand` so `runTestCommand` and `runMain` stop duplicating it.

# Related Files

- `src/run.ts` — `runCommand`, `runMain`, `executeCommand`
- `src/command-error.ts` — `commandErrorExitCode`, `reportCommandError`
- `src/testing.ts` — `runTestCommand`
- `README.md` — `runCommand` / `runMain` contract

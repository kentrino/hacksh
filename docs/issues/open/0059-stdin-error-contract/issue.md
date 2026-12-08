---
title: Reading stdin after EOF throws, and a TTY stdin is not a usage error
theme: reliable-invocation
---

# Problem

`ctx.stdin` can be read once. After `readJsonLines` has consumed input to EOF, a second `readText()` throws `HackshStdinError` with reason `consumed` (exit 1). Node streams return empty data after EOF, so callers expect `""` or an empty iterator.

When a command that requires piped input is run from a terminal, reading fails with reason `tty` and exit 1. Not piping input is a mistake in how the command was invoked, which hacksh otherwise reports as a usage error (exit 2) together with usage.

After this is resolved, the outcome of reading stdin repeatedly, and the exit code for missing piped input, follow the same conventions as the rest of hacksh's errors.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                            | Expected                                   | Actual                                         |
| ----------------------------------------------------- | ------------------------------------------ | ---------------------------------------------- |
| `readText()` after `readJsonLines` has read to EOF    | returns `""`, like a Node stream after EOF | throws `HackshStdinError` (`consumed`), exit 1 |
| `pipe ingest` run from a terminal without piped input | usage error, exit 2                        | `HackshStdinError` (`tty`), exit 1             |

# Rules

- Distinguish "already fully read" from "abandoned part-way" and "read concurrently".
- Exit codes for stdin errors follow the same classification as other invocation errors.

# Open Decisions

- Whether a read after EOF returns empty data or keeps throwing `consumed`.
- Whether reasons `tty` (and `empty`, if applicable) map to exit 2 with usage.

# Related Files

- `src/stdin.ts` — read sessions and reasons
- `src/command-error.ts` — `commandErrorExitCode`
- `src/errors.ts` — `HackshStdinError`
- `docs/issues/closed/0036-context-stdin/issue.md`

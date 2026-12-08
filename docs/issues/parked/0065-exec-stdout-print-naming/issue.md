---
title: Exec option stdout "print" writes to stderr rather than parent stdout
theme: process-execution
parked: needs-decision
---

# Problem

`exec("git", ["push"], { stdout: "print" })` captures the child process's stdout and emits `exec-output` events, which the default printer writes to **stderr** so piped parent stdout (for example `cli | jq .`) stays clean.

The channel separation itself is intentional and desirable, but reading `{ stdout: "print" }` at a call site suggests that the child's output will be printed to parent stdout. In addition, `"pipe"` and `"inherit"` follow Node stdio vocabulary while `"print"` has a hacksh-specific meaning whose difference from `"inherit"` (stderr display via printer vs parent stdout) is not obvious from the name.

# Expected vs Actual

| Invocation                                | Expected                                            | Actual                                                                |
| ----------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| `exec("git", ["push"], { stdout: "print" })` | Child stdout is printed to parent stdout            | Child stdout is captured and emitted via printer events (stderr by default) |

# Rules

- Preserve channel separation: captured progress/diagnostic output must not pollute parent stdout.
- Keep `"inherit"` distinct for directly inheriting parent stdout.
- Ensure `ExecOptions.stdout` / `stderr` JSDoc and README explicitly state which stream receives output under each mode.

# Open Decisions

- Whether to rename `"print"` (for example to `"show"`, `"tee"`, or `"log"`) as a breaking change, or keep `"print"` (interpreting `stdout` as the child stream and `"print"` as forwarding to the printer) and clarify the destination in JSDoc and README.

# Related Files

- `src/exec.ts` — `ExecOptions`, `exec` stream modes
- `src/printer.ts` — `exec-output` stream routing
- `README.md` — `exec` output modes
- `docs/issues/closed/0024-exec-output/issue.md`

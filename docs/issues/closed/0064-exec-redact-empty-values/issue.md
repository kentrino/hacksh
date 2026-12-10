---
title: Exec option redact throws TypeError on empty strings
theme: process-execution
---

# Problem

`readRedact` rejects empty strings in `ExecOptions.redact` with ``TypeError("Exec option `redact` must contain only non-empty strings")``. Because this validation runs before spawning the child process and throws a plain `TypeError` (not a `HackshExecError`), even `{ reject: false }` does not catch it.

In TypeScript CLIs, callers commonly pass optional secrets from the environment such as `{ redact: [process.env.API_TOKEN ?? ""] }`. When the environment variable is unset, the CLI fails with a `TypeError` instead of running without redacting that entry.

There is a real design tradeoff here: silently ignoring `""` (and optionally `undefined`) makes optional secrets ergonomic and avoids crashing on unset environment variables, whereas rejecting `""` fails fast when a caller accidentally passes a missing secret thinking it will be masked.

# Expected vs Actual

| Invocation                                                              | Expected                                                                                         | Actual                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `exec("curl", args, { redact: [process.env.API_TOKEN ?? ""] })` (unset) | Throws `TypeError`; the message explains how to leave out unset secrets (`token ? [token] : []`) | Throws ``TypeError("Exec option `redact` must contain only non-empty strings")`` |

# Rules

- Non-string entries (other than `undefined` if explicitly allowed by type) remain rejected.
- Whatever contract is chosen is stated clearly in `ExecOptions.redact` JSDoc, README, and error messages.
- `reject: false` continues to apply only to child-process execution failures, not invalid option types.

# Design Decisions

- `""` in `redact` stays rejected with `TypeError`. Failing fast tells the caller that a secret they meant to hide is not set, instead of running with nothing redacted.
- Widening the type to `readonly (string | undefined)[]` and dropping `""` and `undefined` at the boundary is rejected: it would hide the missing secret.
- The error message, the `ExecOptions.redact` JSDoc, and the README tell callers to leave out unset values themselves, for example `redact: token ? [token] : []`.

# Related Files

- `src/exec.ts` — `readRedact`, `ExecOptions`
- `README.md` — `exec` redaction documentation
- `docs/issues/closed/0023-context-exec/issue.md`

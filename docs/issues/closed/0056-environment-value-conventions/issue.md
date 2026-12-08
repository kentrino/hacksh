---
title: Option environment variables treat booleans and empty strings differently from hacksh's own variables
theme: reliable-invocation
---

# Problem

Values for options read from environment variables follow rules that differ from common practice and from hacksh's own variables:

1. A boolean option accepts only `"true"` or `"false"`. `PICK_ALL=1` fails with `invalid-boolean` (exit 2).
2. An empty variable (`PICK_NAME=`) is taken as the value `""`. hacksh's own variables (`CI`, `NO_COLOR`, `<CLI_NAME>_LOG_LEVEL`) treat an empty value as unset.

The same process environment is therefore read with two different conventions, depending on whether the variable belongs to hacksh or to the command.

After this is resolved, option environment variables and hacksh's own variables follow one documented rule for empty values, and the accepted boolean spellings are explicit.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation        | Expected                                    | Actual                    |
| ----------------- | ------------------------------------------- | ------------------------- |
| `PICK_ALL=1 pick` | `all = true`                                | `invalid-boolean`, exit 2 |
| `PICK_NAME= pick` | treated as unset, like `CI=` or `NO_COLOR=` | `name = ""`               |

# Rules

- One rule for empty values across all environment variables hacksh reads.
- Boolean parsing stays strict enough that a typo is an error, not a silent `false`.
- Help shows the accepted values (see 0055).

# Open Decisions

- Whether to accept `1`/`0` (and possibly `yes`/`no`) for boolean environment variables, or keep `true`/`false` only and document it.
- Whether an empty value means unset, or is an error for options that require a value.

# Related Files

- `src/environment.ts` — `readEnvValue`, `optionEnvNames`
- `src/parser.ts` — environment candidates and boolean parsing
- `src/printer.ts` — `isTruthyEnv`
- `src/logger.ts` — `<CLI_NAME>_LOG_LEVEL`
- `docs/issues/closed/0030-argument-environment/issue.md`

---
title: Array options are silently excluded from automatic environment variables
theme: natural-api
---

# Problem

Every subcommand option of the `single` form automatically reads an environment variable such as `CONVERT_DRY_RUN`. Repeatable (array) and JSON object options are skipped. `CONVERT_TAG=v1` is ignored without any message, and setting `env` explicitly on an array option throws `TypeError` at definition time.

The only hint is that help omits `(Env: …)` for that option. A user who sets the variable sees no effect and no error.

After this is resolved, array and object options either read the environment through a defined encoding or are excluded in a way the user and author can see.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                    | Expected                      | Actual                                                                |
| --------------------------------------------- | ----------------------------- | --------------------------------------------------------------------- |
| `CONVERT_DRY_RUN=true CONVERT_TAG=v1 convert` | `dryRun: true`, `tag: ["v1"]` | `dryRun: true`, `tag: []`; `CONVERT_TAG` is ignored without a message |

# Rules

- An environment variable that a user would reasonably set for an option is not silently ignored.
- If an encoding is added, it is unambiguous and matches the CLI form (for example JSON for object options).

# Open Decisions

- Whether to support arrays (comma-separated, JSON array, or newline-separated) and object options (JSON) in the environment.
- If unsupported, how to make the exclusion visible (help, README, or a warning).

# Related Files

- `src/environment.ts` — `optionEnvNames`
- `src/schema.ts` — `namedOptionForm`
- `src/command.ts` — `env` validation
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/closed/0056-environment-value-conventions/issue.md`

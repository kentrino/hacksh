---
title: CommandContext.rootArgs excludes positionals and subcommand usage omits root options in synopsis
theme: natural-api
parked: needs-decision
---

# Problem

Two small naming and discoverability gaps exist around root options in subcommands:

1. `ctx.args` includes both named options and `positionals`, whereas `ctx.rootArgs` contains only the root command's named options (`Omit<output<S>, "positionals">`). Reading `rootArgs` at a call site can mislead callers into expecting a `positionals` key.
2. Root options are accepted both before and after a subcommand (`my-cli deploy --profile prod`), and subcommand help includes a `ROOT OPTIONS` section, but the usage synopsis line shows only `my-cli deploy [OPTIONS]` without indicating that root options can also appear after the subcommand.

# Expected vs Actual

| Invocation / Usage                   | Expected                                                      | Actual                                                                            |
| ------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ctx.rootArgs` in a subcommand `run` | Same shape as `ctx.args` (including `positionals`)            | Named options only; `positionals` key is omitted                                  |
| `my-cli deploy --profile prod`       | Unclear from synopsis whether trailing root options are valid | Accepted (exit 0); help has `ROOT OPTIONS` section, synopsis has `[OPTIONS]` only |

# Rules

- Root positionals are not inherited by subcommands.
- Terminology across command definition, runtime context, and help output stays internally consistent.

# Open Decisions

- Whether to rename `ctx.rootArgs` to `ctx.rootOptions` (breaking change) or keep `rootArgs` for symmetry with the `args` schema key and document the exclusion of `positionals` in JSDoc.
- Whether to add `[ROOT OPTIONS]` to subcommand synopsis lines or keep the synopsis short and document trailing root options in the README.

# Related Files

- `src/command.ts` — `ResolvedRootNamedArgs`, `CommandContext`
- `src/run.ts` — root option parsing and resolution
- `src/usage.ts` — synopsis and `ROOT OPTIONS` section
- `docs/issues/closed/0035-parent-command-options/issue.md`

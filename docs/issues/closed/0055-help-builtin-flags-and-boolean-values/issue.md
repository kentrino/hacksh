---
title: Help omits built-in flags and the values boolean options accept
theme: ai-native
---

# Problem

Help output lists user-defined options only. `--help`, `-h`, `--version`, and `-v` are not shown, so a reader cannot tell that they exist, or that a user alias has taken `-v`.

Boolean options accept only `true` and `false` as explicit values (`--all=yes` fails with `invalid-boolean`, `--no-all=false` with `unexpected-value`), and boolean environment variables accept only `true`/`false`. Help shows `--[no-]all` without the accepted values.

After this is resolved, help lists every flag the parser accepts and the values a boolean option accepts.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation       | Expected                                            | Actual                                                        |
| ---------------- | --------------------------------------------------- | ------------------------------------------------------------- |
| `greet --help`   | OPTIONS includes `-h, --help` (and `-v, --version`) | only user-defined options are listed                          |
| `pick --all=yes` | unclear from help: accepted as true, or rejected    | rejected with `invalid-boolean`; help shows only `--[no-]all` |

# Rules

- Help and the machine-readable definition (0008) derive the built-in flags from the same source the parser uses.
- Do not list a flag that the parser would reject for that command.

# Open Decisions

- Where built-in flags appear (in OPTIONS, or in a separate section).
- How to show accepted boolean values and env values compactly.

# Related Files

- `src/usage.ts` — `summarizeUsage`, `renderUsage`
- `src/parser.ts` — built-in flag and boolean parsing
- `src/pretty.ts` — help rendering
- `docs/issues/closed/0008-machine-readable-definition/issue.md`
- `docs/issues/closed/0054-implicit-version-flag/issue.md`

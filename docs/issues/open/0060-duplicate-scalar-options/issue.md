---
title: Repeating a scalar option silently keeps the last value
theme: ai-native
---

# Problem

`--name a --name b` yields `name = "b"` with no error, while repeating a JSON object option such as `--filter` fails with `duplicate-option`. The same CLI applies two rules to the same mistake, and the scalar case hides a likely error in a generated or composed command line.

After this is resolved, repeating a non-repeatable option follows one documented rule for all option forms.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation               | Expected                                                         | Actual                 |
| ------------------------ | ---------------------------------------------------------------- | ---------------------- |
| `pick --name a --name b` | `duplicate-option` usage error, exit 2, as with `--filter` twice | `name = "b"`, no error |

# Rules

- Keep the explicit `--flag --no-flag` override behavior if it is intentionally last-wins, and document it.
- A rule that rejects duplicates reports them through the existing structured usage error.

# Open Decisions

- Whether scalar duplicates become `duplicate-option` errors, or last-wins is kept and documented for every form including JSON options.
- How negation pairs (`--all --no-all`) fit the chosen rule.

# Related Files

- `src/parser.ts` — single-form and JSON-form option recording
- `docs/themes/ai-native.md`

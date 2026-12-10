---
title: Repeating a scalar option silently keeps the last value
theme: ai-native
---

# Problem

`--name a --name b` yields `name = "b"` with no error, while repeating a JSON object option such as `--filter` fails with `duplicate-option`. The same CLI applies two rules to the same mistake, and the scalar case hides a likely error in a generated or composed command line.

After this is resolved, repeating a non-repeatable option follows one documented rule for all option forms.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior. This table is the specification matrix: each row becomes one case of a table-driven test (see Verification Requirements).

| Invocation                               | Expected                                                    | Actual                     |
| ---------------------------------------- | ----------------------------------------------------------- | -------------------------- |
| `pick --name a --name b`                 | `duplicate-option` for `--name`, exit 2                     | `name = "b"`, no error     |
| `--filter '{…}' --filter '{…}'`          | `duplicate-option` for `--filter`, exit 2                   | Same (unchanged)           |
| `--tag a --tag b` (repeatable)           | `tag = ["a", "b"]`                                          | Same (unchanged)           |
| `ls --verbose --verbose`, `ls -vv`       | `duplicate-option` for `--verbose`, exit 2                  | `verbose = true`, no error |
| `ls --all --no-all`                      | `duplicate-option` for `--all`, exit 2                      | `all = false`, no error    |
| `--repo x -r y` (alias)                  | `duplicate-option` for `--repo`, exit 2                     | `repo = "y"`, no error     |
| `cli --repo a create --repo b`           | `duplicate-option` for `--repo` in the root segment, exit 2 | `repo = "b"`, no error     |
| `mid --force leaf --force` (other owner) | Accepted                                                    | Same (unchanged)           |
| `--port abc --port 80`                   | Only `duplicate-option` for `--port`; Zod does not run      | `port = 80`, no error      |
| `--name a --name`                        | Only `missing-value` for `--name`                           | Same (unchanged)           |

# Rules

- A rule that rejects duplicates reports them through the existing structured usage error.
- No new public types, `ValidationIssueReason` values, or `UsageOptionSummary` fields are added; help output is unchanged.

# Design Decisions

1. **One rule for every non-repeatable form.** An option whose `namedOptionForm` is not `"repeatable"` (string, number, enum, boolean, object, record) may appear at most once per segment. A second occurrence fails with `duplicate-option` (`HackshValidationError`, exit 2), one issue per option. This reverses the scalar last-wins behavior recorded in `docs/issues/closed/0007-structured-named-options/issue.md`; the closed issue is not rewritten.
2. **Booleans have no exception.** Same polarity (`--verbose --verbose`, `-vv`, `--no-x --no-x`), opposite polarity (`--all --no-all`, `--no-all --all`), mixed inline values (`--verbose=true --verbose=false`), repeated identical values, and chains of three or more are all duplicates. A wrapper that needs to override a value writes the final value once. A last-wins exception for negation pairs or value-less switches was rejected: it misses same-polarity mistakes, only moves the candidate-order split to another axis, and contradicts what `--verbose=true --verbose=false` looks like.
3. **Identity and scope.** Occurrences are counted per `OptionDefinition.key`, so the schema key, kebab-case name, alias, and `--no-<name|alias>` forms count as the same option. Counting is per token, not per `token.index`, so short clusters such as `-vv` count twice. Root options lifted across a subcommand are checked in the root segment, whether they appear before, after, or on both sides of the subcommand. Same-named options owned by different commands (`mid --force leaf --force`) are separate options and stay accepted. Tokens after `--` and unknown options are out of scope.
4. **Implementation scope.** Extend the existing first-seen check in `resolveArgLayers` (`jsonSeen` / `duplicated`) from the `json` form to all non-repeatable forms. `input[key]` takes only the first occurrence. The `repeatable` branch is not touched, which keeps this change independent of `docs/issues/closed/0057-array-option-environment/issue.md`. No `OptionCardinality`-style type or `once`/`many` vocabulary is introduced; the README uses the existing "repeatable" wording.
5. **Later occurrences.** Later occurrences keep their per-form value interpretation (JSON keeps `parsed ?? raw`) and `hasValue` meaning so provenance can show them, but add no issue other than the single `duplicate-option`. A later invalid JSON value adds no `invalid-json`; a first invalid JSON value and a later duplicate are both reported, as today.
6. **Issue precedence.** `layerIssues` is unchanged. Tokenizer issues (`missing-value`, `invalid-boolean`, …) win over duplicates, so `--name a --name` reports only `missing-value`. A scalar duplicate stops before Zod: `--port abc --port 80` reports only `duplicate-option`.
7. **Issue shape and secrets.** The existing JSON contract is kept: `arg` is the canonical `--<kebabName>`, the message stays `cannot be specified more than once`, and no value is included. `--all --no-all` therefore reports `--all: cannot be specified more than once`. Secret values stay redacted in issues, candidates, and `shadowed`.
8. **Provenance.** Candidates for every non-repeatable form are in occurrence order: the first occurrence is `candidates[0]`, later ones are `shadowed`. With `ok: false`, the first candidate is diagnostic and is not a value the command would run with; the README provenance section says so.
9. **Migration.** Ship as a minor release. The changelog states that the scalar last-wins behavior is reversed, that `runCommand`, the public `parseArgs`, and `explainCommand` are affected, that `-vv` now fails, and how wrappers migrate: emit the final value once, or move injected defaults out of argv into `.meta({ env })` or config, whose precedence is unchanged.

# Out of Scope

- A count form for flags (`-vvv` raising verbosity).
- A per-option last-wins opt-in (like clap's `overrides_with_self`) for wrappers that append overrides to argv.
- Reporting tokenizer issues and `duplicate-option` together across `layerIssues` layers.
- Adding the entered spelling or argv position of the duplicate occurrence to `ValidationIssue`.
- Distinguishing non-adopted diagnostic candidates in `explainCommand` output (`docs/issues/closed/0063-render-explanation-issues/issue.md`).
- A README table mapping each `ValidationIssueReason` to option forms and layers.

# Verification Requirements

- Encode the Expected vs Actual table as one table-driven test (`it.each` over rows of `argv` → expected issues or args), one row per table row, so the issue table and the test stay in one-to-one correspondence. Add the boolean patterns from decision 2 as further rows of the same table rather than as separate ad hoc tests.
- Change the expectations that rely on last-wins: the repeated `--note` case in `src/parser.test.ts`, the `--repo first create --repo second` case in `src/root-args.test.ts`, and the `--repo earlier serve -r later` case in `src/provenance.test.ts` (rebuilt as an `ok: false` explanation with `--repo` first and `-r` shadowed).
- Cover: scalar, enum, number, alias, and kebab/camel spelling duplicates; JSON and scalar duplicates producing the same issue shape; repeatable options still collecting; every boolean pattern in decision 2; lifted root options on both sides of and entirely after a subcommand; different owners accepted; `--name --name b`; `--port abc --port 80`; `--name a --name b --help` still exiting 0; tokens after `--` and unknown options unaffected; secret redaction in issues and provenance.
- Confirm that the existing `missing-value` / `invalid-boolean` precedence tests and the JSON duplicate tests in `src/parser.test.ts` pass unchanged.
- Update `README.md`: the named option section (non-repeatable options, including `--no-` forms, other spellings, and aliases, may be given once, with boolean examples), the repeatable option paragraph, the `duplicate-option` description under `HackshValidationError`, and the provenance section note from decision 8. Add the `CHANGELOG.md` entry from decision 9.

# Related Files

- `src/parser.ts` — `resolveArgLayers`, `layerIssues`, `parseArgs`
- `src/schema.ts` — `namedOptionForm`
- `src/errors.ts` — `ValidationIssueReason`
- `docs/themes/ai-native.md`
- `docs/issues/closed/0007-structured-named-options/issue.md`

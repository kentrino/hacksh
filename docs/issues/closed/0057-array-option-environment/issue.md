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

| Invocation                                          | Expected                                                                 | Actual                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `CONVERT_DRY_RUN=true CONVERT_TAG='["v1"]' convert` | `dryRun: true`, `tag: ["v1"]`                                            | `dryRun: true`, `tag: []`; `CONVERT_TAG` is ignored without a message |
| `CONVERT_DRY_RUN=true CONVERT_TAG=v1 convert`       | `invalid-json` error (`expects a JSON array of strings, e.g. ["a","b"]`) | `dryRun: true`, `tag: []`; `CONVERT_TAG` is ignored without a message |
| `TOOL_FILTER='{"env":"prod"}' tool`                 | `filter: { env: "prod" }`                                                | `TOOL_FILTER` is ignored without a message                            |

# Rules

- An environment variable that a user would reasonably set for an option is not silently ignored.
- Environment encoding for repeatable and object/record options is unambiguous JSON that preserves CLI semantics.
- No new public API types are added; existing `UsageOptionSummary.env` stays `string | undefined`.

# Design Decisions

1. **Uniform binding across named option forms.** `single`, `repeatable`, and `json` named options all receive derived environment variable names and accept `.meta({ env: "NAME" | false })`. Remove the definition-time `TypeError`s in `validateArgsSchema` for `env` on `repeatable` and `json` options (`env: ""` continues to throw). All three forms participate in `assertUniqueEnvNames`, provenance, and `secret` redaction.
2. **Repeatable option encoding (`JSON array of strings`).** Repeatable options decode from a JSON array whose elements are all strings (`["a","b"]` is equivalent to `--tag a --tag b`), preserving CLI-to-Zod coercion parity (e.g. `["1","2"]` with `z.coerce.number()`). Non-JSON input, non-array values (including bare scalars like `CONVERT_TAG=v1`), or arrays containing any non-string element fail before Zod with `invalid-json` and message `expects a JSON array of strings, e.g. ["a","b"]`.
3. **Object/record option encoding (`JSON object`).** `json` options (including `z.object` and `z.record`) reuse `jsonObject`. Invalid JSON, non-object JSON values, or `null` (even on nullable/optional object schemas) fail before Zod with `invalid-json` and message `expects a JSON object`.
4. **Empty and whitespace values.** An empty string (`""`) stays unset. `'[]'` and `'{}'` are valid values that replace config and default values as a whole. Whitespace-only values (e.g. `" "`) fail with `invalid-json`.
5. **Precedence and shadowing.** CLI > Env > Config > Default, with whole-value replacement and no merging. A winning invalid env value fails (`parseArgs` throws) and does not fall back to config or default. A CLI value shadows a malformed env value without error. Decode failures stay in the pre-Zod `layerIssues` layer (which short-circuits Zod validation).
6. **Safe diagnostics.** Never surface `JSON.parse` `SyntaxError.message`, and never interpolate raw input into library error messages. `secret` redaction continues to apply to provenance. `ValidationIssue.index` remains Zod-only (1-based).
7. **Single private format helper and help output.** Keep one private form-to-format helper in `src/environment.ts` driving both decoding and `envDetail` in `src/usage.ts`. Help renders `NAME=<JSON array of strings>` and `NAME=<JSON object>`, unaffected by a custom `valueName`. Document how consumers can derive the env format from `UsageOptionSummary` (`takesValue`, `repeatable`, `valueType`).
8. **Migration and release note.** Ship as a minor release with a migration note covering newly active derived env names (ambient variables may now take effect or fail with `invalid-json`) and route-time collision `TypeError`s (including on `--help`), with explicit `env` rename or `env: false` as the opt-out.

# Out of Scope

- Per-option delimiters (e.g. `envDelimiter`) or bare-scalar fallback for repeatable options.
- Public `EnvBinding` / `EnvFormat` types or a breaking change to `UsageOptionSummary.env`.
- Variadic positionals and unsupported option types (tuples, maps, sets, arrays of objects or booleans).
- Changing pre-Zod `layerIssues` suppression behavior, route-time vs definition-time collision timing, or nested `zod.path` formatting.

# Verification Requirements

- Invert existing `command.test.ts` rejections for `env` on repeatable/object options, update `parser.test.ts` help snapshots, and update `README.md`.
- Cover: sibling and cross-segment env collisions; `reserveRuntimeEnv: false`; explicit `env` on unnamed commands; `z.record` binding; wrappers, pipes, and `zod/mini`; empty collections (`[]`, `{}`), empty env (`""`), whitespace-only, `null`, and numeric-string coercion (`["1","2"]`); CLI shadowing a malformed env value; `parseArgs` throwing without fallback; custom `valueName` not altering env hints; and `secret` provenance redaction.

# Related Files

- `src/environment.ts` — `optionEnvNames`, `assertUniqueEnvNames`, private form-to-format helper
- `src/schema.ts` — `namedOptionForm`
- `src/command.ts` — `validateArgsSchema` (`env` validation)
- `src/parser.ts` — `jsonObject`, `layerIssues`, env decoding
- `src/usage.ts` — `UsageOptionSummary`, `envDetail`
- `docs/issues/closed/0030-argument-environment/issue.md`
- `docs/issues/closed/0056-environment-value-conventions/issue.md`

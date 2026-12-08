---
title: renderExplanation omits validation issues when ok is false
theme: natural-api
---

# Problem

`explainCommand` returns a `CommandExplanation` with `ok: false` and a non-empty `issues` array when argument validation fails. Passing that result to `renderExplanation` renders only `segments` (the adopted values, sources, and shadowed candidates) and omits `issues` entirely.

A caller who writes `renderExplanation(await explainCommand(...))` gets output that looks indistinguishable from a valid invocation, hiding the reason validation failed unless every caller checks `explanation.ok` and formats `issues` manually.

After this is resolved, `renderExplanation` renders validation issues whenever `ok` is `false`, while preserving its existing output for `ok: true` and keeping secret values redacted.

# Expected vs Actual

| Input                                                               | Expected                                              | Actual                                               |
| ------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------- |
| `renderExplanation(await explainCommand(cmd, ["--limit", "abc"]))`  | Renders value provenance and the validation error     | Renders only `segments`; `issues` are not included   |

# Rules

- `ok: true` output remains unchanged.
- `ok: false` output includes the validation issues (target option/positional and reason) after `segments`.
- Secret values remain redacted in rendered issues.
- `renderExplanation` remains a pure string-formatting function with no side effects.

# Open Decisions

- Exact formatting of the issues section (reusing the existing validation error format where possible).
- Whether an option to hide issues is needed, or whether always rendering them when `ok === false` is sufficient.

# Related Files

- `src/provenance.ts` — `renderExplanation`, `CommandExplanation`
- `README.md` — `explainCommand` / `renderExplanation` documentation
- `docs/issues/closed/0039-value-provenance/issue.md`

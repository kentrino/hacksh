---
title: parseArgs returns only parsed values and drops unknown and passthrough arguments
theme: natural-api
---

# Problem

`parseArgs(command, argv)` resolves to the parsed values themselves (`{ limit: 5 }`). The internal result also carries passthrough and unknown arguments, but `parseArgs` discards them. The name and the sibling APIs (`explainCommand` returns an object with metadata, `ctx` exposes `args` and raw argument tokens separately) suggest an `{ args, … }` result.

Because the return value is a bare value object, adding fields later (unknown arguments, passthrough, provenance) would break callers.

After this is resolved, the result of `parseArgs` can be predicted from its name and grow without breaking callers.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                  | Expected                      | Actual         |
| ------------------------------------------- | ----------------------------- | -------------- |
| `await parseArgs(report, ["--limit", "5"])` | `{ args: { limit: 5 }, ... }` | `{ limit: 5 }` |

# Rules

- Use the same field names as `CommandContext` for the same concepts (see 0050).
- Keep the common case (reading the parsed values) short.

# Open Decisions

- Whether `parseArgs` returns an object such as `{ args, unknown, passthrough }`, or keeps returning values under a name that says so.

# Related Files

- `src/parser.ts` — `parseArgs`, `parseCommandArgs`
- `src/run.ts` — `explainCommand`
- `README.md` — composition APIs
- `docs/issues/closed/0050-rename-context-input/issue.md`

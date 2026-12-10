---
title: --version and -v are active even when the command defines no version
theme: natural-api
---

# Problem

`--version` is always recognized, and `-v` is treated as its short form unless a user option claims the alias `v`. When the root command has no `version`, `runMain` searches upward from `process.argv[1]` for a `package.json` and prints its version. When nothing is found, it prints an empty version and exits 0.

A command author who omits `version` expects the flag to be unavailable, and an unrelated ancestor `package.json` can supply the printed value. Whether `-v` means version or a user option also depends on the option set.

After this is resolved, the presence of `--version`/`-v` and the source of the printed version follow from the command definition.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                                 | Expected                                  | Actual                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `greet --version` / `greet -v` on a root without `version` | usage error for an unknown option, exit 2 | exit 0, printing the version of the nearest ancestor `package.json`, or an empty version if none is found |

# Rules

- Omitting `version` does not silently produce a version flag with an unrelated or empty value.
- Keep a short way to opt into reading the version from the package.
- Help and the machine-readable definition reflect whether version flags exist.

# Open Decisions

- Whether package lookup becomes an explicit opt-in (for example `version: "auto"`) or stays implicit with a bounded search.
- Whether `-v` stays a version alias at all.

# Related Files

- `src/parser.ts` — version token detection
- `src/run.ts` — version handling and `fallbackVersion`
- `src/package-version.ts` — `findPackageVersion`

# Compatibility

## Supported environments and verification

- **Package requirements**: Node.js `>=22.18.0`, ESM (`"type": "module"`), and `zod` `^4.0.0` (peer
  dependency; both `zod` and `zod/mini` are supported through `zod/v4/core`).
- **CI-verified environments**:
  - Ubuntu (`ubuntu-latest`) with Node.js 22 and Node.js 24 runs the full format, lint, type check,
    test, and build suite (`vp run ready`).
  - Ubuntu (`ubuntu-latest`) with the minimum supported version Node.js `22.18.0` runs the
    packed-tarball consumer checks (`pnpm test:packed`): installing the packed tarball, checking
    consumer types against published declarations, running the example suite, verifying public
    entry-point contracts, and packing and installing the `examples/greet` `bin` into an
    isolated project outside the workspace.
- **Not in initial support guarantee**: Windows, macOS, Deno, and Bun are not verified in CI and
  are outside the initial compatibility guarantee.

## Versioning and 0.x breaking changes

While hacksh is on `0.x`, breaking changes that improve the API or CLI ergonomics are not deferred
to `1.0`. Breaking changes may occur relatively frequently across minor releases — check the release
notes before upgrading a minor version.

- **Minor releases** (for example `0.34.0` → `0.35.0`): breaking changes are restricted to minor
  bumps. Release notes document the affected surface and migration examples.
- **Patch releases** (for example `0.34.0` → `0.34.1`): preserve public contracts.

## Public contracts and structured events

Compatibility applies to the machine-facing surface: exported TypeScript types and runtime APIs
(`hacksh`, `hacksh/context`, `hacksh/printer`, `hacksh/testing`), CLI argument parsing and exit
codes, structured results and errors (`HackshError`, `kind` and `reason` codes, `ValidationIssue`,
`StdinIssue`, `HackshErrorSummary`), and structured `PrintEvent` and JSONL log records.

- **No separate `schemaVersion`**: JSON output and structured events follow the package version;
  hacksh does not introduce an independent `schemaVersion` field.
- **Forward-compatible consumers**: consumers should ignore unknown fields and unknown event kinds.
  Adding optional fields to an existing event or summary is non-breaking and may ship in a minor
  or patch release.
- **Union additions**: adding a new event kind (`PrintEvent["type"]`) or error summary kind
  (`HackshErrorSummary["kind"]`) that can break exhaustive `switch` checks on public union types is
  released in a minor version.
- **Breaking changes**: removing, renaming, or changing the type or meaning of existing public
  fields, error codes (`kind` or `reason`), or exit codes is a breaking change.
- **Not fixed**: human-readable presentation — error message wording, help layout, colors, and
  symbols — is not part of the stability contract and may change without a breaking bump.
  Zod-owned fields on `ValidationIssue.zod` follow the installed Zod 4 version and are outside
  hacksh's stability contract.

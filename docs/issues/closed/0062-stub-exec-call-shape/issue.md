---
title: StubExecCall uses file while ExecResult uses command for the same invocation
theme: testable-cli
---

# Problem

`createStubExec().calls` records each call as `{ file, args, options }`. The result of the same call exposes `command: { file, args, cwd }`, and the call site `exec("make", ["build"])` names neither. Test authors guess `calls[0].command` and get `undefined`.

The same invocation is described by two shapes, and `command` refers to a nested object in one and is missing in the other.

After this is resolved, a test inspects an exec call with the same names it sees on `ExecResult`.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                   | Expected                                          | Actual                                                    |
| -------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| `exec.calls` after `exec("make", ["build"])` | `[{ command: "make", args: ["build"], options }]` | `[{ file: "make", args: ["build"], options: undefined }]` |

# Rules

- One shape for "the command that was run" across `ExecResult`, exec print events, and test stubs.

# Open Decisions

- Whether `StubExecCall` becomes `{ command: { file, args, cwd }, options }` or `ExecResult.command` is flattened instead.

# Related Files

- `src/testing.ts` — `StubExecCall`, `createStubExec`
- `src/exec.ts` — `ExecResult`
- `README.md` — testing section

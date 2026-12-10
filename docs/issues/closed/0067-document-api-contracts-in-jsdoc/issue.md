---
title: Clarify subtle runtime contracts in JSDoc and README
theme: natural-api
---

# Problem

Several public APIs have intentional runtime contracts that are sound by design, but are not stated in JSDoc where callers see them in their editor (or are easy to miss in the README):

1. **`ctx.stdin` single-consumption**: All `Stdin` read methods (`readText`, `readJson`, `readJsonLines`, etc.) share a one-shot consumption contract, similar to `Response.text()`. A second read rejects with `HackshStdinError` (`reason: "consumed"`) even after reaching EOF or reading empty input.
2. **`CommandDef.run` exit codes and `runCommand` rejections**: `run` returns `void` (0) or an integer exit code in `0..255`. Returning a number outside `0..255` is treated as a programmer error and rejects with `TypeError` in `runCommand` without invoking `onError` (which handles `HackshError` only).
3. **Testing helpers (`createStubExec`, `runTestCommand`)**:
   - `createStubExec` applies the same trailing-newline stripping and emits the same `exec` events as real `exec`.
   - Returning `undefined` from a stub exec handler signals an unexpected command (test setup failure); returning `{}` signals an empty successful result.
   - Unhandled stub exec/prompt calls reject the `runTestCommand` promise rather than populating `TestCommandResult.error` (which is reserved for reported `HackshError` instances from the command under test).
4. **Prompt `initialValue` in non-interactive mode**: `initialValue` sets the initial interactive selection/default, not a fallback used when non-interactive mode fails with `HackshPromptError`.

After this is resolved, callers can see these contracts directly in editor hover JSDoc and in the corresponding README sections without reading implementation code.

# Rules

- Do not change runtime behavior in this issue; document the existing contracts accurately.
- Keep JSDoc concise (1–2 sentences per symbol) and aligned with the implementation.

# Related Files

- `src/stdin.ts` — `Stdin` interface and read method JSDoc
- `src/command.ts` — `CommandDef.run` JSDoc
- `src/run.ts` — `runCommand` and `onError` JSDoc
- `src/testing.ts` — `createStubExec`, `StubExecHandler`, `runTestCommand`, `TestCommandResult` JSDoc
- `src/prompts.ts` — `SelectOptions` / prompt option JSDoc
- `README.md` — stdin, `runCommand`, prompts, and testing sections

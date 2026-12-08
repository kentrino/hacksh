---
title: Piping stdout disables prompts even when stdin is a terminal
theme: terminal-output
---

# Problem

Interactivity is `!ci && stdinIsTTY && stdoutIsTTY`, because the pretty printer draws prompts on stdout. Running `release | jq .` from a terminal therefore makes the first `prompt.select` fail with `HackshPromptError` (`non-interactive`) and exit 1, although the user can still answer on the terminal. The error message gives no reason, so the user cannot tell that the pipe on stdout caused it.

Meanwhile log, exec, and other human-facing events already go to stderr. Drawing prompts on stdout mixes human UI into the channel that machine output (`output.json`) uses.

After this is resolved, piping the command's data output does not disable prompts on its own, and a non-interactive failure explains which condition caused it.

# Expected vs Actual

What a reader of the README and the call site predicts, compared with the current behavior:

| Invocation                                       | Expected                                       | Actual                                                                               |
| ------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `release --token s3cr3t \| jq .` from a terminal | prompts still work because stdin is a terminal | the first `prompt.select` fails with `non-interactive`, exit 1, with no reason given |

# Rules

- Keep machine output on stdout free of prompt rendering.
- Interactivity depends only on whether the user can see and answer the prompt.
- A non-interactive prompt error names the cause (`CI`, stdin not a TTY, render target not a TTY).

# Open Decisions

- Where prompts render (stderr or `/dev/tty`) and how this interacts with the terminal lock and output queue.
- Whether `TerminalMode` needs a separate render-target TTY flag.

# Related Files

- `src/printer.ts` — `resolveTerminalMode`, event streams
- `src/pretty.ts` — prompt rendering
- `src/prompts.ts` — non-interactive error
- `docs/issues/closed/0048-separate-wait-from-prompt/issue.md`

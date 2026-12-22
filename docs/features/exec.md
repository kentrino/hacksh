# External commands

Every `run` context has an `exec` function that starts an executable with an argument array. It
never uses a shell, so spaces, quotes, `$`, `;`, `|`, and `*` in arguments reach the child
unchanged. By default it resolves with the captured output and rejects with `HackshError`
(`detail.kind === "exec"`) when the command fails. Pass `reject: false` to receive failures as results instead. Prefer this
context API to `node:child_process`, `spawnSync`, or a custom subprocess wrapper inside a command
handler so execution uses the invocation’s environment, cancellation, and printer.

```ts
import { HackshError } from "hacksh";

const check = defineCommand({
  name: "check-head",
  async run({ exec, logger }) {
    const head = await exec("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
      reject: false,
    });
    if (head.status === "failed") {
      // Only this specific exit means that the revision was not found.
      if (head.reason === "exit-code" && head.exitCode === 1) {
        logger.warn("The repository has no HEAD commit");
        return;
      }
      // Missing executables, cancellation, and other failures must still fail the command.
      throw new HackshError("Could not inspect HEAD", { kind: "exec", result: head });
    }
    logger.info("HEAD is {commit}", { commit: head.stdout });
  },
});
```

Results have `status` `"succeeded"` or `"failed"`, the `command` (`file`, `args`, `cwd`), and
UTF-8 `stdout` and `stderr` with one final newline removed. A failure's `reason` is `exit-code`
(with `exitCode`), `signal` (a signal the child received from elsewhere, with `signal`), `spawn`
(the executable or cwd could not be used, with `error`), or one of `timeout`, `aborted`, and
`output-limit` when hacksh stopped the child. The return type follows `reject`: omitted or `true`
gives `ExecSuccess`, while `false` or a `boolean` variable gives `ExecResult`, which must be
narrowed before reading `exitCode`.

### Working with captured output

Use `stdout` directly for a single value such as a commit ID or repository path. Do not call
`.trim()` on paths: surrounding whitespace can be part of the name. `exec` already removes one
final LF or CRLF; it preserves other whitespace and NUL separators.

Interpret structured output according to the child command’s format. If it offers JSON, request
that format and parse it with `JSON.parse` (and a Zod schema when validation is needed). For Git’s
`--porcelain -z` output, keep the NUL delimiters and parse the records in a named, application-specific
helper. Splitting that format on newlines would break paths containing newlines. hacksh does not
parse Git records or infer whether stdout is text, JSON, or a list.

### Execution options

Options are `cwd`, `env`, `input`, `reject`, `timeout` (milliseconds), `signal` (an
`AbortSignal`), `maxBuffer` (bytes per stream, default 100,000,000), `forceKillAfterDelay`
(milliseconds, default 5,000), and `dryRun`. Every call also stops with `aborted` when the
invocation's `signal` aborts. `input` is written to stdin and closed; otherwise stdin is empty.
Output beyond `maxBuffer` is truncated to that many bytes. On timeout, abort, or output limit,
hacksh sends `SIGTERM` to the child it started and `SIGKILL` after `forceKillAfterDelay`; it does
not stop grandchildren, and it does not wait for them to close inherited pipes. Invalid arguments
or options reject with `TypeError` without starting anything, even with `reject: false`.

The child's environment starts from the invocation's `env` option on `runCommand` or `runMain`, or
from `process.env` when that is absent. The `env` option on `exec` sets variables and removes those
set to `undefined`. Concurrent invocations with different `env` options do not share settings.
`exec` error messages (`detail.kind === "exec"`) include the command and the reason but never the child's output; read
`error.detail.result` for the full failure. The summary sent to the printer in an `error` event omits it.

With a command printer, `exec` sends an `exec` event before starting a child. The event has
`phase: "start"`, `command` (`file`, `args`, and `cwd` when set), `stdio`, and `interactive`. It does
not include `env` or `input`. The UI adapter starts a task titled with the redacted command
and shows `cwd` when set. Pass `display: false` to suppress the `exec` event. Pass
`redact` with secret values to replace every occurrence in the file, arguments, and cwd with `***`
in the event, the result's `command`, the `exec` error message, and a `spawn` failure's
`error`. The child still receives the real values, and its captured output is returned unchanged.
Every `redact` entry must be a non-empty string. An empty string rejects with `TypeError`, even
with `reject: false`, so that a secret you meant to hide but never set fails early instead of
silently going unredacted. Leave unset values out before calling `exec`:

```ts
const token = process.env.API_TOKEN;
await exec("deploy", ["--token", token ?? ""], { redact: token ? [token] : [] });
```

`dryRun: true` does not start the child and does not write `input`. The result is
`{ status: "skipped", command }` with the redacted command and no `stdout`, `stderr`, or `exitCode`.
The `exec` event uses `phase: "skip"` and the same command, stdio, and `interactive` flag.
The UI marks the task as skipped. Omit `dryRun`, or pass `false`, to keep
today's success or failure result. A boolean `dryRun` returns the union of a skip and the executed
result, so narrow `status` before reading output. `reject` does not apply to a skip. An invocation
signal that is already aborted still fails as `aborted` before any skip event, and `reject` applies
to that failure. Option checks still run, including `input` together with `stdin: "inherit"`.
Even in a non-interactive invocation or while the terminal is busy, `exec` sends the skip event to
the printer and returns the skipped result. `display: false` suppresses the event. `exec` does not
read `dryRun` from CLI flags or `context.args`.

```ts
await exec("git", ["worktree", "add", path, branch], { cwd: repository });
await exec("gh", ["auth", "login", "--with-token"], { input: token, display: false });
await exec("curl", ["-H", `Authorization: Bearer ${token}`, url], { redact: [token] });
```

Child output is captured by default and never written to the terminal by hacksh. Set `stdin`,
`stdout`, or `stderr` to `"inherit"` to hand that stream of the parent process to the child; an
inherited stream bypasses the printer and any `stdout`/`stderr` writers given to `runMain` or
`runCommand`, and its result field is `""`. `input` cannot be combined with `stdin: "inherit"`.
Set `stdout` or `stderr` to `"print"` to capture the stream as usual and also show it: each line
is sent through the printer as an `exec-output` event (`stream`, `text`). The UI adds each line
to the task on stderr. With the task hidden, it displays the lines as notices. `"print"` does not take
the terminal lock and still shows its lines with `display: false`. Displayed lines are redacted with
`redact`, stripped of escape sequences and control characters, and show only the text after the last
bare `\r`; the captured result is unchanged. Every line is delivered before `exec` resolves.

Set `interactive: true` when the child talks to the user through the terminal, including tools
that open `/dev/tty` themselves; hacksh cannot detect that, and it does not create a PTY.

```ts
// Select a row: the table goes to stdin, the selection comes back on stdout.
const { stdout: picked } = await exec("fzf", [], { input: table, interactive: true });
// Hand the whole terminal to a long-running command.
await exec("gh", ["run", "watch", id], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
```

These calls fail before starting the child, without an `exec` event, and follow `reject` like any
other failure. `non-interactive` applies when `interactive: true` is used outside an interactive
mode (the same rule as prompts). `overlapping` applies when a call that uses the terminal
(interactive or inheriting a stream) starts while
a prompt or another such call is active. A prompt started during such a call fails with
`HackshError` (`detail.kind === "prompt"`, `reason: "overlapping"`). Captured calls can run alongside prompts. Signals such
as Ctrl-C reach the whole foreground process group; hacksh does not forward them or manage jobs.

To test a command without starting processes, call its `run` with a context whose `exec` is your own
function of type `Exec`.

# Test a command

Import `runTestCommand`, `createStubExec`, `createStubPrompter`, and `createStubStdin` from
`hacksh/testing`.
`runTestCommand` calls `runCommand` and resolves with the exit code, any `HackshError`, and the
`PrintEvent` values from that call, including the reported error. Log records below the
primary output's level are not recorded, so `trace` and `debug` records need `logLevel`. With `onError`, the error is
passed to the callback and is not recorded as an event. The default environment is empty, and the default streams are
not a terminal. The module does not import a test runner.

Pass `stdin` as a string or a `TerminalInput` stream. Omit it for immediate EOF. Use
`JSON.stringify(value)` for JSON, `["a", "b"].join("\n")` for text lines, or
`values.map((value) => JSON.stringify(value)).join("\n")` for JSON Lines.

`prompt` and `exec` default to stubs that throw when the command asks for an answer or runs a
command you did not describe. The test still fails when the command catches that error.
Pass answers and an exec handler for the calls you expect. `calls` lists each prompt and each
external command in order. `createStubPrompter` stubs only input prompts; `wait` is not stubbed:
the command's `wait` runs its callback directly and records `wait` events in `result.events`.
Each `exec.calls` entry is `{ command, options }`. `command` has the same `{ file, args, cwd }`
shape as `ExecResult.command` (`args` defaults to `[]`), but holds the values the child process
would receive: `redact` is not applied, so a handler can match on and assert secret arguments.
The exec handler receives the same shape. Return `{}` for an empty successful result, or
`undefined` for a command the test does not expect, which fails the setup like an unanswered prompt.
The stub sends the same `exec` events and strips one final newline from `stdout` and `stderr`, as
the real `exec` does. As with the real `exec`, a call with invalid arguments returns a rejected
promise; it is not recorded. A stub exec or prompt call with no valid answer rejects the
`runTestCommand` promise; `result.error` holds only a `HackshError` the command reported.

```ts
import { defineCommand } from "hacksh";
import { createStubExec, createStubPrompter, runTestCommand } from "hacksh/testing";

const deploy = defineCommand({
  name: "deploy",
  async run({ prompt, exec, output }) {
    const confirmed = await prompt.confirm({ message: "Deploy?" });
    if (!confirmed) return 1;
    const built = await exec("make", ["build"]);
    output.println(built.stdout);
  },
});

const prompt = createStubPrompter([{ kind: "confirm", value: true }]);
const exec = createStubExec(() => ({ stdout: "built\n" }));
const result = await runTestCommand(deploy, [], {
  prompt,
  exec,
  stdin: JSON.stringify({ name: "demo" }),
});

result.exitCode; // 0
result.events; // includes { type: "output", kind: "text", text: "built\n" }
exec.calls; // [{ command: { file: "make", args: ["build"], cwd: undefined }, options: undefined }]
```

For a pipe command, `result.records` lists the values `emit` wrote successfully, as they appear on
the wire, in order. Values that failed are not included. `records` is `undefined` for a command
that is not a pipe command. Pass `stdin` as above to feed the command's `input`.

```ts
const result = await runTestCommand(onlyPublic, [], {
  stdin: [
    { name: "a", version: "1", private: true },
    { name: "b", version: "2" },
  ]
    .map((value) => JSON.stringify(value))
    .join("\n"),
});

result.records; // [{ name: "b", version: "2" }]
```

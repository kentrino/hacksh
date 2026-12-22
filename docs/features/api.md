# Programmatic API and errors

## Entry points

- `hacksh` exports command definition and execution, `getContext` / `withContext`, logging configuration (`LogDestination` and
  `LogLevel`), errors and their details (such as `ValidationIssue` and `StdinIssueSummary`), and
  usage inspection (`summarizeUsage` and its summary types).
- `hacksh/context` exports `getContext`, `withContext`, and `HackshContext` for libraries and
  helpers that need the active invocation's `logger`, `signal`, `exec`, and `wait` without
  importing interactive terminal dependencies.
- `hacksh/printer` exports printer factories, terminal-mode helpers, `Printer`, `PrintEvent`, and
  renderer payload types such as `LogRecord` and `HackshErrorSummary`.
- `hacksh/testing` exports helpers for testing commands.

`defineCommand` accepts handlers returning `number | void | Promise<number | void>`; it does not
infer arbitrary result types. `CommandDef<S, Children>` describes the argument schema and child
commands, without a result type parameter. The third type parameter is invocation data and defaults
to `unknown`. `defineCommandWith<Data>()` types that value as `Data` for each `runCommand` or
`runMain` call. The fourth type parameter is the root named options required by descendant
`rootArgs` schemas. `runCommand`, `runMain`, and `runTestCommand` accept a root command only when
its own named options satisfy that parameter. When the definition sets a string `name`,
`defineCommand` returns `NamedCommandDef`, which keeps `name: string`. The four entry points accept
only a `RootCommandDef` root: a `NamedCommandDef` without `rootArgs`. A root without `name` is a type
error as well as a runtime `TypeError`. A root that sets `rootArgs` is also a type error (and throws
`TypeError` at runtime): only the root's `args` define root options. Because `NamedCommandDef`
allows `rootArgs`, a value annotated as `NamedCommandDef` is not accepted; annotate roots with the
exported `RootCommandDef` type instead. `runCommand(command, argv, options)` returns
`Promise<number>`: an integer exit code from 0 through 255, with `undefined`, help, and version
normalized to 0. A thrown `HackshError`, including routing, argument, environment, config, prompt,
stdin, and exec failures, is reported through the invocation's printer (with usage when it applies)
and resolves to its exit code, as `runMain` would exit. A missing subcommand on a root without `run`
reports `missing-command` and resolves to 2. Pass `onError` to receive the original error, typed as
`HackshError`, instead of that report; the exit code stays the same. Invalid return values reject
with `TypeError` without calling `onError`, and other exceptions and output failures reject the promise. `runCommand` never
exits or prints a return value.

Both `runMain` and `runCommand` accept `exitCodes` to replace the default exit code of an error
category for that invocation: `usage` (default 2; `detail.kind === "usage"` or `"validation"`),
`stdin` (1, or 2 for `tty`; `detail.kind === "stdin"`), `pipe` (1; `detail.kind === "pipe"`), `error` (1; any
other `HackshError`), and `unexpected` (1; errors that are not a `HackshError`, reported by
`runMain` only, since `runCommand` rejects with them). The mapping also covers errors raised before
the command is resolved. It does not change `detail.kind === "exit"`, a cancelled prompt (130), or a
signal exit. A value that is not an integer from 0 through 255, or an unknown category, throws
`TypeError`. Use it when a caller such as a hook runner gives specific exit codes a meaning.

```ts
import { HackshError, runCommand } from "hacksh";

let failure: HackshError | undefined;
const exitCode = await runCommand(main, ["nope"], {
  onError(error) {
    failure = error;
  },
});
exitCode; // 2
failure instanceof HackshError && failure.detail.kind === "usage"; // true, reason "unknown-command"
```

`runMain(command)` reads `process.argv`, applies the exit code, and handles thrown `HackshError`
instances with the same report and exit codes as `runCommand`. Other exceptions are reported as
unexpected errors with exit code 1 and are not passed to `onError`; the stack is a `debug` log
record. Pending output is drained and signal listeners are removed on both success and rejection. Output failures also reject, including while reporting a CLI
error; they are not hidden by a forced exit. See
[Cancellation and exit status](./cancellation.md) for exit codes.
Use `argv` to inject arguments. Omitting it uses `process.argv.slice(2)`; an empty array is an
explicit empty invocation. `runMain` returns `Promise<void>`. A reusable entry point is an ordinary
local function:

```ts
import { runMain } from "hacksh";

const mainEntry = (argv: readonly string[] = ["--verbose"]) => runMain(main, { argv });
await mainEntry(); // uses the local default
await mainEntry([]); // explicitly supplies no arguments
```

Help and the usage appended to usage errors use the invocation's printer.
Usage events target stdout for help and stderr for errors. Pass `onError` to `runMain` or
`runCommand` to replace the entire default display of a `HackshError`, including usage and errors
from invalid runtime environment variables.
The callback receives the original error instance and controls its own output. If it
throws or rejects, `runMain` drains output, removes its listeners, and rejects without exiting;
`runCommand` drains output and rejects:

```ts
await runMain(main, {
  argv: ["--help"],
  async onError(error) {
    console.error(`gh-pr-commits: ${error.message}`);
  },
});
```

## Composable run functions

Use ordinary functions and `await`; no handler factory or result envelope is required.
Throw a `HackshError` subclass for an expected CLI failure. Catch only the specific failures
the caller can recover from and rethrow everything else:

```ts
import { z } from "zod";
import { defineCommand, HackshError, type CommandContext } from "hacksh";

class AppError extends HackshError {}

class NotFoundError extends AppError {
  readonly id: string;

  constructor(id: string) {
    super(`User ${id} was not found`);
    this.id = id;
  }
}

const users = new Map([["alice", { id: "alice", displayName: "Alice" }]]);

function loadUser(id: string) {
  const user = users.get(id);
  if (!user) throw new NotFoundError(id);
  return user;
}

const schema = z.object({ id: z.string() });

function run({ args, output }: CommandContext<typeof schema>) {
  try {
    output.json(loadUser(args.id));
  } catch (error) {
    if (error instanceof NotFoundError) {
      output.json({ id: error.id, displayName: "Guest" });
      return;
    }
    throw error;
  }
}

const command = defineCommand({ name: "show-user", args: schema, run });
```

The context's `args` is the validated, transformed schema output, not raw argv. Domain functions
such as `loadUser` need not depend on `CommandContext`. Omit the recovery branch when an expected
failure should reach `runMain` and be displayed there.

`HackshError(message?, options?)` supports the standard `ErrorOptions.cause` and uses the concrete
subclass name as `error.name`. Application subclasses can add their own fields. A plain `Error`,
`TypeError`, or non-error thrown value is not classified as an expected CLI failure. Do not
blanket-wrap unknown exceptions in `HackshError`: doing so would hide that distinction.

## Printers and events

Interactive non-pipe commands using the default printer with all three process streams
connected to a terminal show an inline Ink run view below the command. Logs wrap to the
terminal width. Click a log message to inspect its details. Objects and arrays with
children can be expanded independently, including in inline verbose logs. Click a command to
expand its latest line into up to five recent lines. The invocation stays muted
and printed child output has a gray background when color is enabled.

Set `HACKSH_BACKGROUND='#ffffff'` for a white terminal, or supply your terminal's
actual background as `#RRGGBB`. This adjusts the interactive colors without changing
the terminal background. Without an override, the printer assumes white for
`COLORFGBG` background indices 7 and 15 and a dark background otherwise.

- Press **v** to toggle full inline history of debug and trace lines. In normal mode, only the
  latest verbose line appears inline until the next regular log arrives. An explicit log level
  puts the matching records in the main log instead.
- Click **Outputs** or press **o** to hide or show the results. The count tracks stdout
  events, including partial writes. The panel starts open.
- Press **Tab** to switch focus between the log and **Outputs** when open. Scroll with the arrow keys or Page Up and Page Down. Press End to return to the
  latest lines.

When the command succeeds, the view clears its own lines and writes the stdout results. Warnings and error logs are transient too.
Configure file logging to keep a record. On failure or interruption the run view also
replays the main log. History stays in memory for the duration of the command.

Prompts and waits temporarily take over the display. An `exec` with inherited streams
uses the normal terminal. Direct writes such as `console.log` and children spawned outside
`exec` bypass the run view and can disappear when it closes. Use `output` for results,
or pass `printer: createPlainPrinter({})` from `hacksh/printer` for ordinary terminal output.

Import `Printer` and `PrintEvent` from `hacksh/printer`. Narrow `PrintEvent` on `event.type` to
infer its payload. If you need to name types shared with command APIs, such as `UsageSummary`,
`ValidationIssue`, or `LogLevel`, import them from `hacksh`.

Pass a `printer` in `options` to receive all output produced by an invocation as structured events:

```ts
import { runCommand } from "hacksh";
import type { PrintEvent, Printer } from "hacksh/printer";

const events: PrintEvent[] = [];
const printer: Printer = {
  async print(event) {
    events.push(event);
  },
};

await runCommand(main, ["--help"], { printer });
// events[0] is { type: "usage", usage, text, stream: "stdout" }
```

To choose a printer from validated root options and the resolved terminal mode (for example an
`--ascii` or `--events` flag), pass `selectPrinter({ rootArgs, mode })` to `runMain` or
`runCommand` instead of `printer` (combining both is a type error and throws `TypeError` at
runtime). `rootArgs` is inferred from the root command's named options without positional
arguments. `selectPrinter` runs synchronously once after all root and subcommand arguments
validate, and before interactive output or the command handler starts; it is not called for
`--help`, `--version`, or routing and validation failures. Returning `undefined` keeps automatic
output selection (including the interactive run view), while returning a `Printer` replaces the
primary printer (with `logLevel` reapplied and interactive mode disabled) without duplicating file
logs:

```ts
await runMain(cli, {
  selectPrinter: ({ rootArgs }) =>
    rootArgs.ascii ? createPlainPrinter({ symbols: "ascii" }) : undefined,
});
```

Use `eventStream` from `hacksh/printer` to follow the built-in printer's `stdout` and `stderr`
routing while choosing your own format:

```ts
import { eventStream, type Printer } from "hacksh/printer";

const printer: Printer = {
  print(event) {
    process[eventStream(event)].write(`${event.type}\n`);
  },
};
```

The current events are `usage`, `version`, `error`, `log`, `prompt`, `wait`, `output`, `exec`, and
`exec-output`. `eventStream` returns `stdout` for `output`, `version`, and usage that asks for
stdout, and `stderr` for everything else, including `prompt` and `wait`. Usage events include the resolved command's schema-free name, version, description,
synopsis, arguments, options, and visible child
commands, plus rendered text and the intended `stdout` or `stderr` stream. Version events include
the version string. Error events contain a schema-free summary with an explicit `kind`, standard
`Error` fields, custom enumerable properties, and recursively canonical causes. A usage error adds
`reason` and, when the command path is known, `route` with `commandPath`. An unknown command also
adds `token` and the visible `candidates`. A prompt error adds `reason` and `prompt` on the summary,
plus `nonInteractiveReason` when `reason` is `non-interactive`.
`HackshErrorSummary` is a union discriminated by `kind`: `error`, `usage`, `validation`, `config`,
`prompt`, `stdin`, `exec`, `exit`, `thrown`, or `unexpected`. Narrow on `kind` before reading the
fields of that kind; the same property names on other errors stay in `properties`. `runMain` uses
`unexpected` for errors that are not `HackshError`; that summary has only `name` and `message`.

```ts
const printer: Printer = {
  print(event) {
    if (event.type !== "error") return;
    if (event.error.kind === "prompt") console.error(event.error.prompt.kind, event.error.reason);
    if (event.error.kind === "exec") console.error(event.error.reason);
    if (event.error.kind === "exit") console.error(event.error.exitCode);
  },
};
```

A validation error uses `reason` `invalid-arguments` and lists issues. Each issue has a hacksh
`reason` and may name `option`, `positional`, or `env`. Zod's `code`, `path`, and `details` stay on
the issue and can change with the Zod version. Summaries omit Zod's raw `input`. Log events contain
the structured record described above. Prompt events contain
the prompt kind (`select`, `autocomplete`, `confirm`, or `text`), status, current value or choices,
placeholder, and validation message. Wait events contain the `WaitState` described in
[Waiting for work](./wait.md). Output
events carry `kind: "text"` with `text` or `kind: "json"` with `data`. Printer calls are serialized, may be asynchronous, and are
drained before `runCommand` or `runMain` completes or exits. A printer rejection rejects
`runCommand`.

Use `createPlainPrinter({ color, symbols, stdout, stderr })` to reuse the built-in text
renderer with custom writable targets. Every option is optional. `color` is one boolean or a
`{ stdout, stderr }` pair; when omitted, each stream is colored by the `resolveTerminalMode` rules,
using `process.env` and whether the stream the printer writes to is a TTY.
`symbols` is `"unicode"` (the default) or `"ascii"`. When `stdout` and `stderr` are both omitted,
the printer writes through the console like the built-in output, so `runMain(cli)` and
`runMain(cli, { printer: createPlainPrinter() })` print the same thing. When only one is omitted,
that stream is written to `process.stdout` or `process.stderr` directly.
When a run receives `printer`, the printer decides color, symbols, and destinations; the run's
`env`, `stdout`, and `stderr` options do not affect how it renders.
The renderer has no public theme API. Replacing the fixed presentation requires a custom `Printer`.
Wrappers can import `resolveTerminalMode` from `hacksh/printer`. It accepts
`ResolveTerminalModeOptions` (`env`, `stdinIsTTY`, `stdoutIsTTY`, and `stderrIsTTY`) and returns a
`TerminalMode`. It honors `CI` and `NO_COLOR`.

## Standalone parsing and help

For parsing and usage rendering without execution, use the composition APIs. `parseArgs`
parses exactly the supplied command definition and argument segment and resolves to a
`ParseArgsResult`: `args` is the schema output, and `rawArgs` has the same shape as `ctx.rawArgs`
(`argv` is a copy of the supplied segment, `unknown` holds tokens kept by `allowUnknownArgs: true`,
and `passthrough` holds tokens after `--`). It throws `HackshError` (`detail.kind === "validation"`) on failure. It remains asynchronous to support async Zod
refinements and transformations. It does not route subcommands, act on help or version tokens, or
bypass validation; callers that resolve commands themselves must pass the selected command and
its segment. `renderUsage` returns a string synchronously with no output side effects. `showUsage`
omits the printer by default and prints with `createPlainPrinter()`; pass `printer` to override it. It sends the same text and structured help summary as a usage event,
and awaits the printer. Its optional `stream` defaults to `"stdout"`. `summarizeUsage(command)`
returns the same canonical help metadata carried by a usage event. Argument and option summaries
include `valueType` (`"string"`, `"number"`, or `"boolean"`) when the schema is one of those inputs,
and `opaque: true` when a check, refinement, or transform is not expressed by the other fields.
`builtins` lists the built-in flags the parser accepts for that command as
`UsageBuiltinFlagSummary` values (`name`, `flags`, `description`). `help` is always present.
`version` is present only for the root when it declares `version`. A short flag is left out of
`flags` when an option claims that alias.

`explainCommand(root, argv, options)` routes like `runCommand`, loads config with the same rules,
and explains each segment from the root to the leaf without calling `run`. It returns a
`CommandExplanation` with `ok: true` and an empty `issues` tuple on success, or `ok: false` and
at least one issue when validation fails. Pass `env` to override `process.env`.
`renderExplanation(explanation)` returns a string with each adopted value, its source, and the
shadowed candidates in priority order. When `ok` is `false`, it appends the validation issues after
the segments in the same `Invalid arguments:` format as a validation `HackshError`, one line per issue.

Each `ValueExplanation` has a `status` of `"unset"`, `"set"`, or `"default"`. If `status !== "unset"`,
`source` is available, and `value` is available as `unknown` unless `redacted` is true. Narrow on
`source.kind` to read `flag` for `"option"` or the 1-based `position` for `"positional"`. The other
source kinds are `"env"`, `"config"`, and `"default"`. A CLI option supplied without its required
value still has a source, but its `value` is `undefined`.
When a non-repeatable option is given more than once, its candidates are listed in the order they
were entered: the first occurrence is the source and later ones are `shadowed`. The explanation
then has `ok: false` with a `duplicate-option` issue, so that first value is diagnostic only and
not a value the command would run with.
`.meta({ secret: true })` on an option or positional argument reports `redacted: true` instead of
exposing a supplied value in provenance. Help omits secret defaults. The environment variable name
stays visible.

`explainCommand().issues`, `detail.issues` on a `validation` `HackshError`, and `issues` on error summaries with
`kind: "validation"` share the `ValidationIssue` shape (summaries use `ValidationIssueSummary` without `zod`). Use its structured fields instead of parsing
the human-readable `arg` label. `option` is the kebab-case option name, `positional` is the 1-based
argument slot, and `index` is the 1-based element of a repeated option. `env` names the environment
variable, and `config: { scope, file, keyPath }` identifies the config file and key that supplied
the value.
For a Zod failure, `issue.zod` contains version-dependent Zod details outside the stable contract.
CLI-only issues and error summaries omit `zod`.

Pass the root and `{ commandPath: ["deploy"] }` to `renderUsage`, `summarizeUsage`, or `showUsage`
to select a child. Use subcommand keys. For example,
`renderUsage(main, { commandPath: ["deploy"] })` shows the full invocation and root-derived
environment variable names. `summarizeUsage` includes the root's named options in `rootOptions`,
which help prints under `ROOT OPTIONS` after `OPTIONS`. An unknown key or empty segment throws
`TypeError`. If you omit `commandPath` or pass `[]`, the supplied command is the root. This also
applies when you pass `ctx.command` from a subcommand handler. `ctx.commandPath` is the path of the
running command. `ctx.renderUsage()` returns the same text as `renderUsage` for that path, and
`await ctx.showUsage()` prints it. Throw `new HackshError("Use --all or --name, not both", { kind: "usage" })`
from a handler to report usage for the full invocation. If you omit `route`,
hacksh fills it in with the running command's routed path.

`describeCommandTree` validates the root tree like `runCommand`: a root without `name`, a root with `rootArgs`, colliding parent and child option names, or a child `rootArgs` key missing from the root throw `TypeError`. `summarizeUsage`, `renderUsage`, and `showUsage` do not validate, so they accept a partial tree. Its nodes omit `rootOptions`.

`describeCommandTree(command)` returns that command and its nested subcommands as `CommandTreeNode`
values. A node's `name` is its `subCommands` key (the root's own `name` for the root). Each node has the invocation `commandPath`, `hidden`, `runnable`, the resolved
`allowUnknownArgs` value, the same argument and option summaries as `summarizeUsage`, and the
same `builtins`. Hidden
subcommands stay in the tree and stay out of help text. Tokens after `--` are passthrough on every
command. `describeCommandTree` accepts only a command that satisfies the root rules, so a typical
subcommand (no `name`, or with `rootArgs`) throws `TypeError`. Use `summarizeUsage` to inspect a
single subcommand.

```ts
import { parseArgs, renderUsage, showUsage } from "hacksh";
import { createPlainPrinter } from "hacksh/printer";

const { args, rawArgs } = await parseArgs(main, ["42", "--repo", "owner/repo", "--", "-v"]);
// args is inferred from the schema as:
// { positionals: [string]; repo?: string }
// rawArgs.passthrough is ["-v"]

const text: string = renderUsage(main); // does not write output
await showUsage(main); // built-in pretty printer
await showUsage(main, {
  printer: createPlainPrinter({ color: false }),
  stream: "stderr",
});
```

## Errors

All expected CLI failures are instances of a single `HackshError` class:

```ts
new HackshError(message?, detail?, options?)
```

`detail` is a discriminated union (`HackshErrorDetail`) stored on `error.detail` (default `{ kind: "error" }`), and `options` is standard `ErrorOptions` (for example `{ cause }`). Narrow on `error.detail.kind` to access kind-specific fields:

- `"error"` — general expected CLI failure. Extend `HackshError` for application-specific errors.
- `"usage"` — routing, argument, and runtime environment failures. `reason` is
  `unknown-command`, `missing-command`, `invalid-arguments`, or `invalid-environment` (or a custom string). `route`
  carries `commandPath` when it was supplied or when a handler throws the error for the routed
  command. An unknown command also includes `token`, visible `candidates`, and (when close
  visible subcommands match) `suggestions`. `runMain` and
  `runCommand` do not print usage for `invalid-environment` errors.
- `"validation"` — argument and option validation failures (`reason: "invalid-arguments"`), whose `issues` identify CLI
  names such as `--repo` or `<PR>` and rejected unknown tokens in `issues[].arg`. Each
  `ValidationIssue` has one of eight reasons: `missing-value`, `unexpected-value`,
  `invalid-boolean`, `unexpected-argument`, `missing-argument`, `invalid-value`, `invalid-json`,
  or `duplicate-option`. When an `unexpected-argument` is a mistyped long option and valid long
  options match closely, `suggestions` lists up to three help-form flags (omitted when empty). Zod
  failures use `invalid-value` unless a more specific reason applies.
  `duplicate-option` means a non-repeatable option was given more than once in one command
  segment. Its `arg` is the canonical `--<name>` with the message
  `cannot be specified more than once`, whichever spelling was repeated, and it never includes the
  values. It is reported before schema validation, so `--port abc --port 80` reports only the
  duplicate.
- `"prompt"` — interactive prompt failures. Summaries place `reason` and `prompt` (and `nonInteractiveReason` when `reason === "non-interactive"`) on the
  summary itself.
- `"stdin"` — standard input failures (`tty`, `empty`, `invalid-json`, `invalid-value`,
  `consumed`, `overlapping`, `aborted`, `input-error`). A `tty` error exits with 2; the other
  reasons exit with 1. The detail carries `reason`, a 1-based `line`
  for JSON Lines failures, and `issues` for schema failures. Each `StdinIssue` has a `message`
  and optional `path` and `code`. In an error summary with `kind: "stdin"`, each `StdinIssueSummary`
  preserves those fields. String keys and numeric indices stay unchanged. Symbol path segments
  become strings (for example, `"Symbol(key)"`) for JSON output. This error does not print usage.
- `"config"` — config file failures (`read`, `parse`, `invalid-shape`). Summaries place
  `reason`, `file`, and, when known, `line` and `column` on the summary. The message does not
  include file contents. Summaries omit the cause. This error does not print usage.
- `"pipe"` — a pipe command broke its output contract. `reason` is `invalid-value`
  (the value failed the schema), `not-serializable` (it is not strict JSON), `duplicate` (a second
  `pipe.json` value), `missing` (no `pipe.json` value on a successful exit without `empty: true`),
  `closed` (`emit` after the command finished), `disconnected` (the downstream reader closed the
  pipe), or `write-error` (stdout failed). `issues` lists schema failures. Summaries have
  `kind: "pipe"`, `reason`, and (when present) sanitized `issues`. The invalid value is never written, and this error does not print usage.
- `"exec"` — external command failures when `reject` is not `false`, with the full failure
  in `error.detail.result`. Summaries have `kind: "exec"` and place only `result.reason` on the summary as
  `reason`.
- `"exit"` — thrown by a command handler to exit with a specific status code (`0`–`255`)
  and optional message. Summaries have `kind: "exit"` and place `exitCode` on the summary.

### Migrating from subclass error APIs

Replace removed subclasses (`HackshUsageError`, `HackshValidationError`, `HackshExitError`, `HackshPromptError`, `HackshStdinError`, `HackshConfigError`, `HackshPipeError`, `HackshExecError`) with `HackshError` and `detail.kind`:

```ts
import { HackshError } from "hacksh";

// Throwing:
// Before: throw new HackshExitError(2, "Health check failed");
throw new HackshError("Health check failed", { kind: "exit", exitCode: 2 });

// Before: throw new HackshUsageError("Use --all or --name, not both");
throw new HackshError("Use --all or --name, not both", { kind: "usage" });

// Catching / inspecting:
// Before: if (error instanceof HackshUsageError && error.reason === "unknown-command") { ... }
if (error instanceof HackshError && error.detail.kind === "usage") {
  if (error.detail.reason === "unknown-command") {
    console.error(error.detail.route?.token);
  }
}
```

Custom `Printer` implementations that exhaustively switch on `event.error.kind` (`HackshErrorSummary`) should add a `case "pipe":` branch:

```ts
import type { HackshErrorSummary } from "hacksh/printer";

function formatError(summary: HackshErrorSummary): string {
  switch (summary.kind) {
    case "pipe":
      return `${summary.message} (pipe: ${summary.reason})`;
    // ...handle "error" | "usage" | "validation" | "config" | "exec" | "exit" | "prompt" | "stdin" | "thrown" | "unexpected"
  }
}
```

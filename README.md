# hacksh

Define a type-safe command-line interface with a Zod 4 object schema. The same schema parses and
validates arguments, infers the value passed to `run`, and generates help. Run external commands
with the context’s `exec`, write results with `output`, use its `logger` for progress, and request
interactive input with `prompt`.

[Install](#install) · [Quick start](#quick-start) · [Arguments](#arguments) ·
[Subcommands](#subcommands) · [Feature slices](#feature-slices) · [The run context](#the-run-context) ·
[Pipe commands](#pipe-commands) · [Testing](#testing) · [Reference](#reference)

## Install

```sh
pnpm add hacksh zod
```

hacksh is an ESM package and supports Node.js 22.18 or newer. Zod is a peer dependency, so an
application controls the Zod 4 version it uses. The public schema types and schema inspection use
the shared `zod/v4/core` API and accept schemas created with either `zod` or `zod/mini`. See
[Compatibility](./docs/features/compatibility.md) for CI-verified environments, `0.x` breaking-change rules, and
structured event stability.

## Quick start

Save this as `git-summary.mts` and run it from a Git repository. The command shows the
latest commit by default. Pass a revision to inspect a different commit or `-C` to select a repository.

```ts
import { z } from "zod";
import { defineCommand, runMain } from "hacksh";

const main = defineCommand({
  name: "git-summary",
  version: "0.1.0",
  description: "Show a commit summary",
  args: z.object({
    positionals: z.tuple([
      z.string().default("HEAD").meta({ title: "REF", description: "Commit to inspect" }),
    ]),
    repo: z.string().optional().meta({ description: "Repository directory", alias: "C" }),
  }),
  async run({ args, exec, output }) {
    const [ref] = args.positionals;
    const { stdout } = await exec(
      "git",
      ["show", "--no-patch", "--format=%h %s", "--end-of-options", ref],
      { cwd: args.repo },
    );
    output.println(stdout);
  },
});

await runMain(main);
```

```sh
node git-summary.mts
node git-summary.mts HEAD~1 -C ./my-repo
node git-summary.mts --help
node git-summary.mts --version
```

`args` is inferred from the Zod schema, and `exec` runs external commands with an argument array,
captures output with one final newline removed, throws on failure, and observes invocation cancellation.

Every command gets `--help` from its schema. Set `version` to enable `--version`.
The remaining snippets reuse the imports above where needed.

See the [runnable examples](./examples/README.md) or [package a CLI for npm](./docs/features/packaging.md).

## Arguments

Use named fields for options and a `positionals` tuple for arguments that depend on order.
For example, `copy out a.txt b.txt -v --dry-run` sets both flags and collects two source files.

```ts
const copy = defineCommand({
  name: "copy",
  args: z.object({
    positionals: z.tuple([z.string().meta({ title: "DESTINATION" })], z.string()),
    verbose: z.boolean().default(false).meta({ alias: "v" }),
    dryRun: z.boolean().default(false),
  }),
  run({ args, output }) {
    const [destination, ...files] = args.positionals;
    output.json({ destination, files, verbose: args.verbose, dryRun: args.dryRun });
  },
});
```

Boolean flags accept both `--verbose` and `--no-verbose`. Options that take a value accept
`--repo path` or `--repo=path`. Use `.meta()` to add aliases and descriptions to generated help.

Use `z.coerce.number()` for numeric strings and `z.array(z.string())` for repeated options
such as `--tag api --tag cli`. Unknown options are rejected by default.

Named options also read environment variables. For example, `GIT_SUMMARY_REPO=./my-repo`
sets `repo` unless you pass `--repo` or `-C`. To load config files too, call
`await runMain(main, { config: true })`. Command-line values take precedence over environment
variables, then config files, then schema defaults.

See [argument rules](./docs/features/arguments.md), including
[environment variables](./docs/features/arguments.md#environment-variables),
[config files](./docs/features/arguments.md#config-files), and
[forwarding arguments](./docs/features/arguments.md#unknown-arguments-and-forwarding).

## Subcommands

The keys in `subCommands` become command names. In this example,
`worktree --repo ./project new --name feature` runs only the `new` handler.

```ts
const main = defineCommand({
  name: "worktree",
  args: z.object({ repo: z.string() }),
  subCommands: {
    new: defineCommand({
      args: z.object({ name: z.string() }),
      async run({ args, logger }) {
        logger.success("Created {name}", { name: args.name });
      },
    }),
  },
});
```

Root options can appear before or after the subcommand. A child can read them through
`rootArgs`. Run `worktree new --help` to see both sets of options.

See [subcommands](./docs/features/subcommands.md) for routing, aliases, and hidden commands.

### Feature slices

Keep each subcommand's schema, `run` handler, and tests together in a feature directory.
Export the command and register it in the CLI entry point. For example, add a
`worktree check` command that validates a branch name with Git.

```ts
// features/check/command.mts
import { defineCommand, type CommandContext } from "hacksh";
import { z } from "zod";

const schema = z.object({ name: z.string() });

async function run({ args, exec, output }: CommandContext<typeof schema>) {
  const { stdout } = await exec("git", ["check-ref-format", "--branch", args.name]);
  output.println(stdout);
}

export const checkCommand = defineCommand({ args: schema, run });
```

```ts
// cli.mts
import { defineCommand, runMain } from "hacksh";
import { checkCommand } from "./features/check/command.mts";

await runMain(defineCommand({ name: "worktree", subCommands: { check: checkCommand } }));
```

`CommandContext<typeof schema>` keeps the extracted handler's arguments typed. Pass just the
values each helper needs. Helpers deeper in the call stack can also use
[`getContext()`](#shared-execution-context) to access `exec`, `logger`, `wait`, and `signal`.

See [composable run functions](./docs/features/api.md#composable-run-functions) for error handling
and the [example CLI](./examples/features/src/features.ts) for a larger command tree.

## The run context

The [run context reference](./docs/features/run-context.md) lists every field passed to
`run`, including `rootArgs`, `rawArgs`, `paths`, `data`, and `signal`.

Use `exec` to run an executable with an argument array. Use `output` for results on stdout
and `logger` for progress on stderr, so users can pipe results to another command.

```ts
const branch = defineCommand({
  name: "branch",
  async run({ exec, output, logger, wait }) {
    logger.info("Checking the current branch");
    const { stdout } = await wait(() => exec("git", ["branch", "--show-current"]), {
      message: "Reading Git metadata",
    });
    output.json({ branch: stdout });
  },
});
```

[External commands](./docs/features/exec.md) run without a shell and throw on failure by default.
[Waiting for work](./docs/features/wait.md) explains when the spinner appears.
For more on formatting, see [command output](./docs/features/terminal.md),
[structured logging](./docs/features/logging.md), and [terminal UI](./docs/ui.md).

### Interactive input

```ts
const deploy = defineCommand({
  name: "deploy",
  async run({ logger, prompt }) {
    const environment = await prompt.select({
      message: "Environment",
      options: [
        { value: "staging", hint: "safe default" },
        { value: "production", label: "Production" },
      ] as const,
      initialValue: "staging",
    }); // "staging" | "production"
    const confirmed = await prompt.confirm({ message: `Deploy to ${environment}?` });
    if (!confirmed) return;
    logger.success("Deploying to {environment}", { environment });
  },
});
```

In CI or without an interactive terminal, prompts reject with a `HackshError` even when
`initialValue` is set. For automation, accept an option and prompt only when it is missing.

See [interactive input](./docs/features/prompts.md) for autocomplete, multiselect, text,
passwords, and non-interactive behavior. Use [standard input](./docs/features/stdin.md)
to read piped data.

### Cancellation and exit status

`exec` and prompts observe the invocation's `signal`. Pass it to other cancellable APIs too.
Return an integer from 0 through 255 to set the exit code, or return nothing for success.

```ts
import { runCommand } from "hacksh";

const health = defineCommand({
  name: "health",
  async run({ signal }) {
    const response = await fetch("https://example.com/health", { signal });
    return response.ok ? 0 : 2;
  },
});

const exitCode = await runCommand(health, []); // number
```

`runCommand` resolves to the exit code without exiting the process. Use `runMain` at the CLI
entry point. See [cancellation and exit status](./docs/features/cancellation.md) for error handling.

Throw a [`HackshError`](./docs/features/api.md#errors) for a failure the user can act on,
such as `throw new HackshError("Choose a branch before deploying")`. `runMain` reports
a plain `Error` as unexpected, skips `onError`, and sets exit code 1.

### Shared execution context

A helper can call `getContext()` to use the active command's `exec`, `logger`, `wait`,
and `signal` without passing the context through every function. For example, the
branch command above can delegate its Git query to a helper.

```ts
import { getContext } from "hacksh";

async function currentBranch() {
  const { exec, logger } = getContext();
  logger.debug("Reading the current branch");
  const { stdout } = await exec("git", ["branch", "--show-current"]);
  return stdout;
}
```

Call `getContext()` inside the helper so it picks up the invocation active at call time.
Outside a command or an explicit scope, the fallback logger stays silent and `exec`
still runs the child process. Use [`withContext`](./docs/features/context.md) to override
selected fields for one async call, for example to inject a test double for `exec`.
The [context example](./examples/features/src/commands/context.ts) scopes the logger
while keeping the command's `exec`.

## Pipe commands

Use `definePipeCommand` to validate JSON at both ends of a pipeline. For example,
`echo '{"name":"Ada"}' | greet` writes `{"message":"Hello, Ada!"}` to stdout.

```ts
import { definePipeCommand, pipe, runMain } from "hacksh";
import { z } from "zod";

const greet = definePipeCommand({
  name: "greet",
  input: pipe.json(z.object({ name: z.string() })),
  output: pipe.json(z.object({ message: z.string() })),
  async run({ input, emit }) {
    await emit({ message: `Hello, ${input.name}!` });
  },
});

await runMain(greet);
```

See [pipe commands](./docs/features/pipes.md) for JSON Lines and checking a pipeline before running it.

## Testing

Use `runTestCommand` with stubs to test a command without opening a prompt or starting a child process.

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
});

result.exitCode; // 0
result.events; // includes { type: "output", kind: "text", text: "built\n" }
exec.calls; // [{ command: { file: "make", args: ["build"], cwd: undefined }, options: undefined }]
```

See [testing commands](./docs/features/testing.md) for stdin, pipe commands, and error assertions.

## Reference

- [Run context](./docs/features/run-context.md) covers handler fields and typed invocation data with `defineCommandWith`.
- [Shared execution context](./docs/features/context.md) explains how helpers access the active invocation.
- [Output](./docs/features/output.md) covers terminal mode, color, and stream selection.
- [Programmatic API and errors](./docs/features/api.md) covers entry points, composable handlers,
  printers, events, standalone parsing, and error migration.
- [Compatibility](./docs/features/compatibility.md) lists tested environments and public contracts.
  During `0.x`, minor releases may include breaking changes.

## Security

To report a security vulnerability privately instead of opening a public issue, see
[`SECURITY.md`](./SECURITY.md).

## Development

| Command                | Description                                |
| ---------------------- | ------------------------------------------ |
| `vp check`             | Format, lint, and type check               |
| `vp test`              | Run tests                                  |
| `pnpm test:packed`     | Run the CI tarball checks locally          |
| `pnpm test:prompt-pty` | Probe prompts in a real terminal           |
| `vp pack`              | Build the package entry points into `dist` |
| `vp run ready`         | Run check, test, and build                 |

The autocomplete API has PTY tests in `src/autocomplete-pty.test.ts`.
Run them with `pnpm test run src/autocomplete-pty.test.ts`. They launch
`src/fixtures/autocomplete-pty-cli.ts`, a CLI using the public `prompt.autocomplete`
API, and interpret its output with a headless terminal, checking visible choices,
placeholder transitions, cursor coordinates, and submission/cancellation cleanup.
For manual terminal verification, run `node src/fixtures/autocomplete-pty-cli.ts`.
Expected screens use indented multiline strings; ANSI handling stays in
`src/test-support/terminal.ts`. OS IME composition windows are outside this suite.
The development-only `node-pty` dependency requires Python and a C/C++ build
toolchain (Xcode Command Line Tools on macOS).

The regular `vp test` suite includes the examples and resolves their imports to source.
CI also installs the tarball in a temporary copy of the examples on Node 22.18.0,
checks their types against the published declarations, reruns the example tests, and packs and
installs `examples/greet` into an outside temporary project to verify its `bin`.

## Name and acknowledgments

The name comes from 拍手 (_hakushu_), the Japanese word for "clap", as a nod to
[clap](https://github.com/clap-rs/clap), the command-line argument parser for Rust. It is spelled
with _hack_ and _sh_, as in shell.

hacksh draws heavily on [Citty](https://github.com/unjs/citty) for its command API design and
[Clack](https://github.com/bombshell-dev/clack) for its interactive prompts and terminal output.
Many thanks to both projects and their contributors. hacksh uses Zod schemas for argument validation
and type inference, including tuples for positional arguments; it does not guarantee API or behavior
compatibility with Citty or Clack.

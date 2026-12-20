# hacksh

Define a type-safe command-line interface with a Zod 4 object schema. The same schema parses and
validates arguments, infers the value passed to `run`, and generates help. Run external commands
with the context’s `exec`, write results with `output`, use its `logger` for progress, and request
interactive input with `prompt`.

- [Install](#install)
- [Quick start](#quick-start)
- [Examples and packaging](#examples-and-packaging)
- [Arguments](#arguments)
  - [Options and flags](#options-and-flags)
  - [Positional arguments](#positional-arguments)
  - [Argument metadata](#argument-metadata)
  - [Environment variables](#environment-variables)
  - [Config files](#config-files)
  - [Unknown arguments and forwarding](#unknown-arguments-and-forwarding)
- [Subcommands](#subcommands)
- [The run context](#the-run-context)
  - [External commands](#external-commands)
  - [Command output](#command-output)
  - [Structured logging](#structured-logging)
  - [Interactive input](#interactive-input)
  - [Cancellation and exit status](#cancellation-and-exit-status)
  - [Shared execution context](#shared-execution-context)
- [Pipe commands](#pipe-commands)
  - [Check a pipe before running it](#check-a-pipe-before-running-it)
- [Output](#output)
- [Programmatic API and errors](#programmatic-api-and-errors)
  - [Entry points](#entry-points)
  - [Composable run functions](#composable-run-functions)
  - [Printers and events](#printers-and-events)
  - [Standalone parsing and help](#standalone-parsing-and-help)
  - [Errors](#errors)
- [Compatibility](#compatibility)
- [Security](#security)
- [Development](#development)
- [Name and acknowledgments](#name-and-acknowledgments)

## Install

```sh
pnpm add hacksh zod
```

hacksh is an ESM package and supports Node.js 22.18 or newer. Zod is a peer dependency, so an
application controls the Zod 4 version it uses. The public schema types and schema inspection use
the shared `zod/v4/core` API and accept schemas created with either `zod` or `zod/mini`. See
[Compatibility](#compatibility) for CI-verified environments, `0.x` breaking-change rules, and
structured event stability.

## Quick start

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
git-summary
git-summary HEAD~1 -C ./my-repo
git-summary --help
git-summary --version
```

`args` is inferred from the Zod schema, and `exec` runs external commands with an argument array,
captures output with one final newline removed, throws on failure, and observes invocation
cancellation. See [Arguments](#arguments) for option and positional rules,
[The run context](#the-run-context) for `exec`, `output`, `logger`, `prompt`, and `signal`, and
[Output](#output) for how results and logs are split between stdout and stderr.

## Examples and packaging

Runnable examples live under [`examples/`](./examples/README.md). To go from a runnable command to
a distributable npm `bin` package, see the minimal packable CLI in
[`examples/packable-cli/`](./examples/packable-cli/README.md):

- **Requirements**: Node.js `>=22.18.0` (`"type": "module"`, no build step) and executable
  permissions on the `bin` script (`chmod +x bin/hacksh-greet.js`, starting with
  `#!/usr/bin/env node`).
- **Package layout**: `package.json` declares `bin`, `files` (`["bin", "src"]`), `engines`, and
  runtime dependencies (`hacksh` and `zod`), keeping `test/` out of the published tarball.
- **Run → Test → Pack → Local install**:

```sh
# 1. Build hacksh in this workspace and run the CLI
pnpm build
node examples/packable-cli/bin/hacksh-greet.js World --greeting Hi --repeat 2

# 2. Run unit tests with node:test and hacksh/testing
(cd examples/packable-cli && node --test)

# 3. Pack the CLI into a tarball (no npm publish or GitHub auth needed)
pnpm --dir examples/packable-cli pack

# 4. Verify local install and installed bin end-to-end (same flow as CI)
pnpm test:packed
```

See [`examples/packable-cli/README.md`](./examples/packable-cli/README.md) for the manual local
install commands into a temporary project outside the workspace.

## Arguments

### Options and flags

Boolean fields are flags and other fields take a value. Both a schema key and its kebab-case form
are accepted (`--dryRun` and `--dry-run`). Every boolean flag also accepts a `--no-` prefixed form
that sets it to `false`, such as `--no-verbose`, which is how a default-on flag is disabled.
Boolean flags also accept the explicit forms `--verbose=true`, `--verbose=false`,
`--verbose=1`, and `--verbose=0` (lowercase, exact match); other inline values and values on a negated flag (such as
`--no-verbose=false`) are validation errors. Value options accept `--repo ./my-repo` and
`--repo=./my-repo`; values such as `false` remain strings for non-boolean fields.

An option that is not repeatable may be given at most once per command. Every spelling of the
option counts: the schema key, the kebab-case form, aliases, and `--no-` forms. A second occurrence
is a validation error with reason `duplicate-option` and exit code 2, even when the values agree.
This applies to booleans as well: `--verbose --verbose`, `-vv`, `--all --no-all`, and
`--verbose=true --verbose=false` are all rejected. To override a value, pass the final value once.
A root option given both before and after the subcommand counts as given twice. Options with the
same name on different commands, such as `mid --force leaf --force`, are separate options.

Boolean flags are shown in help as `--[no-]name` because they also accept the `--no-` form. The
`negatable` field of `UsageOptionSummary` carries the same information for machine-readable
help, where `flags` keeps the literal `--name` spelling.

`--help` is always built in. `--version` is built in only when the root command declares `version`:

- `--version` is a root-only builtin. Without a root `version`, `--version` and `-v` are unknown
  options: a usage error with exit code 2, or tokens in `rawArgs.unknown` with
  `allowUnknownArgs: true`.
- A `version` string prints as is. `version: "auto"` reads `version` from the nearest
  `package.json` above the executable (`process.argv[1]`, resolved through symlinks), so a
  published CLI reports its package version without repeating it in code. Only that one file is
  read. If it is missing, unreadable, not JSON, or has no string `version`, hacksh throws an
  `Error`, and `runMain` reports it and exits with 1. `runCommand`, `runMain`, and
  `runTestCommand` resolve `"auto"` the same way. Help omits the `"auto"` value.
- A subcommand's `version` only appears in its help heading and does not enable `--version`.
- Without an alias of the same letter, `-h` and `-v` are shorthands for `--help` and `--version`.
  Defining an `h` or `v` alias on an option replaces the shorthand while keeping `--help` and
  `--version` available.
- Help lists the built-in flags the parser accepts at the end of `OPTIONS`, such as
  `-h, --help  Show help` and `-v, --version  Show version`.
- Both `help` and `version` option names are reserved and throw a `TypeError` from `defineCommand`
  on every command.
- Output selection does not reserve any additional command-line flags, so names such as `--json`,
  `--output`, and `--log-format` remain available to application schemas.

### Positional arguments

Declare positional arguments as a `z.tuple` in the `positionals` field. Tuple items are assigned in order,
and the tuple rest collects all remaining values. Optional or defaulted items must come after
required ones, and items cannot be booleans or arrays. The `positionals` field is never a named option.

```ts
const copy = defineCommand({
  name: "copy",
  args: z.object({
    positionals: z.tuple(
      [z.string().meta({ title: "DESTINATION", description: "Output directory" })],
      z.string().meta({ title: "FILES", description: "Input files" }),
    ),
  }),
  run({ args, output }) {
    const [destination, ...files] = args.positionals; // [string, ...string[]]
    output.json({ destination, files });
  },
});
```

```sh
copy out a.txt b.txt   # { positionals: ["out", "a.txt", "b.txt"] }
```

Help and validation errors label each item with its `.meta({ title })`, such as `<DESTINATION>` and
`[FILES...]`. Untitled items are labeled by position (`ARG1`, `ARG2`, ...) and an untitled rest is
labeled `ARGS`. Use `z.array` instead of a tuple to accept only variadic values. Without a rest,
additional positional arguments are rejected by default, as are unknown options.

### Argument metadata

Use Zod 4 `.meta({ alias, valueName, env, config, secret, title, description })` to annotate argument
schemas. Importing hacksh adds types for `alias`, `valueName`, `env`, `config`, and `secret` to Zod's
global metadata. Other metadata keys remain allowed. Metadata does not change schema keys or
validation error paths. Generated help includes `z.enum` choices and descriptions, including
inside supported schema wrappers and tuple items.

```ts
const convert = defineCommand({
  name: "convert",
  args: z.object({
    positionals: z.tuple(
      [z.enum(["small", "large"]).meta({ title: "SIZE", description: "Item size" })],
      z.string().meta({ title: "INPUT", description: "Input files" }),
    ),
    format: z
      .enum(["json", "yaml"])
      .optional()
      .meta({ description: "Output format", alias: "f", valueName: "FORMAT" }),
    overwrite: z.boolean().default(true).meta({ description: "Replace existing files" }),
    verbose: z
      .boolean()
      .default(false)
      .meta({ description: "Show details", alias: ["v", "V"] }),
  }),
});
```

```sh
convert large -f yaml -v a.txt b.txt
# { positionals: ["large", "a.txt", "b.txt"], format: "yaml", overwrite: true, verbose: true }
```

```text
USAGE convert [OPTIONS] <SIZE> [INPUT...]

ARGUMENTS

  SIZE  Item size (Choices: small, large) (Required)
  INPUT...  Input files

OPTIONS

  -f, --format=<FORMAT>  Output format (Choices: json, yaml)
  --[no-]overwrite  Replace existing files (Default: true)
  -v, -V, --[no-]verbose  Show details (Default: false)
```

- `alias` gives a named option one or more single-character short forms. Defining `v` above replaces
  the default `-v` version shorthand, so `convert -v` sets `verbose`.
- `valueName` sets the value label of a named option.
- `env` overrides an option's automatic environment variable name, or disables it with `false`.
- `config` overrides a named option's config key with a dot-separated path such as `auth.token`.
  Use `false` to skip config lookup for the option.
- `secret: true` hides the default value in help and redacts values in `explainCommand` for a named
  option or positional argument. The handler still receives the parsed value.
- `title` labels a positional argument; `description` supplies its help text.

Place metadata on the outer schema to override metadata inherited through wrappers. Zod's native
`.describe(text)` remains equivalent to description metadata; new code should use `.meta({ description: text })`.
With `zod/mini`, use `.check(mini.meta({ ... }))`.

`defineCommand` validates metadata types and throws a `TypeError` for empty or multi-character
aliases, duplicate aliases, and option-only metadata (`alias`, `env`, `config`, `valueName`) on positional
schemas.

For repeatable named options, use a scalar array. For example, `tag: z.array(z.string())` collects
`--tag a --tag b` as `["a", "b"]`. Only these array options may be repeated; any other option given
twice fails with `duplicate-option`. A `z.object(...)` or `z.record(...)` option accepts one JSON
object, such as `--filter '{"env":"prod"}'`. `defineCommand` rejects named options whose input is an
array of objects or records, even with wrappers such as `.optional()`, `.default()`, or `.nullable()`.

### Environment variables

Named options can also be set from environment variables. The default variable name joins the root
name, the subcommand keys on the route, and the option key in upper snake case.

```ts
const deploy = defineCommand({
  args: z.object({
    target: z.string(),
    dryRun: z.boolean().default(false),
    token: z.string().meta({ env: "GITHUB_TOKEN" }),
  }),
  run: ({ args }) => args,
});
const main = defineCommand({ name: "my-cli", subCommands: { deploy } });
```

```sh
MY_CLI_DEPLOY_TARGET=prod MY_CLI_DEPLOY_DRY_RUN=true GITHUB_TOKEN=t my-cli deploy
# { target: "prod", dryRun: true, token: "t" }
```

- A command-line argument wins over the environment, and the environment wins over a config file
  and the schema default. `--no-dry-run` overrides `MY_CLI_DEPLOY_DRY_RUN=true`.
- Values go through the same schema as command-line values. Boolean options accept only `true`,
  `false`, `1`, and `0` (lowercase, exact match). An empty value is treated as unset, so the
  default, config file value, or required-option error applies.
- A repeatable (array) option reads a JSON array of strings. `MY_CLI_DEPLOY_TAG='["a","b"]'` is
  the same as `--tag a --tag b`, so `z.coerce.number()` elements still coerce `["1","2"]`. Any
  other value, such as `v1`, `[1]`, or `{}`, fails with `invalid-json`.
- An object or record option reads a JSON object, such as `MY_CLI_DEPLOY_FILTER='{"env":"prod"}'`.
  A value that is not a JSON object, including `null`, fails with `invalid-json`.
- `[]` and `{}` are valid and replace the config file value and the default as a whole; values are
  never merged. A whitespace-only value is not valid JSON and fails with `invalid-json`. A malformed
  environment value fails even when a config file or default exists, unless a command-line value
  overrides it.
- `env: "NAME"` replaces the derived name and `env: false` turns it off. Positional arguments get no
  derived name.
- Help shows the name as `(Env: MY_CLI_DEPLOY_TARGET)`, and `UsageOptionSummary.env` carries it.
  For a boolean option, help also shows the accepted values, such as
  `(Env: MY_CLI_DEPLOY_DRY_RUN=true|false|1|0)`. Array options show
  `(Env: MY_CLI_DEPLOY_TAG=<JSON array of strings>)`, and object options show
  `(Env: MY_CLI_DEPLOY_FILTER=<JSON object>)`, whatever their `valueName`.
  Errors name the variable but never include its value.
- To find the encoding from a `UsageOptionSummary`, check `repeatable` first (JSON array of strings),
  then `valueType === "json"` (JSON object). Otherwise `takesValue` means the value is used as is,
  and an option without a value is a boolean (`true`, `false`, `1`, or `0`).
- `runCommand` and `runMain` read the `env` option, defaulting to `process.env`.
  `parseArgs(command, argv, { env })` reads the environment only when `env` is given.
- Two options that resolve to the same name on one route, such as a root `deployTarget` and a
  `deploy` subcommand's `target`, make the invocation throw a `TypeError`. The built-in runtime variables `<CLI_NAME>_LOG_LEVEL`,
  `<CLI_NAME>_LOG_FILE`, and `<CLI_NAME>_LOG_DIR` (for example `MY_CLI_LOG_LEVEL`) are reserved; an
  option that resolves to one of them also throws a `TypeError` unless it sets `env: false` or an
  explicit non-conflicting `env` name.

### Config files

`runCommand`, `runMain`, `runTestCommand`, and `explainCommand` only load config files when you opt in.
Pass `config: { cwd: repoRoot }` to start the project config search at a specific directory.
With `config: true` or `config: {}`, the search starts at `process.cwd()` except in `runTestCommand`,
which uses an isolated `cwd`. To load a project config file in a test, pass an explicit `{ cwd }`.

Omit `config` or pass `config: false` to disable loading. Pass a `LoadedConfig` to use preloaded
layers without file I/O. `parseArgs` accepts only `LoadedConfig` and does not read files. When
running a command, help and version return before any config file is read.

```ts
await runCommand(main, process.argv.slice(2), { config: { cwd: repoRoot } });
```

With a root command named `my-cli`, hacksh looks for `my-cli.config.json` in `cwd` and walks up
through its parent directories. The walk stops at the home directory when `cwd` is
inside it, and otherwise continues to the filesystem root. The first matching file wins. Ancestor
files are not merged. The user file is `config.json` in the app config directory from
`resolveAppPaths` (`~/.config/my-cli` on Linux and macOS, `%APPDATA%\my-cli` on Windows). Absolute
`XDG_*_HOME` values win on every platform. Relative XDG values are ignored.

`resolveAppPaths({ name })` and `loadConfig({ name })` use `process.env` for app paths and
`os.homedir()` for the default home directory. An explicit `env` replaces `process.env` for
app path variables. Pass `env: {}` to ignore XDG and Windows app-data variables.

Set `homeDir`, `platform`, and `env` on the invocation options to override the defaults.
When calling `loadConfig` directly, pass `cwd` as `loadConfig({ name, cwd })`.

Layers come back as `{ scope, file, data }` with the project layer before the user layer. hacksh
does not merge those objects. Each named option takes the first layer that has its key. The default
key is the subcommand path without the root name, then the option key: `--profile` is `profile`,
and `my-cli deploy --dry-run` is `deploy.dryRun`. `.meta({ config: "auth.token" })` replaces that
path. `.meta({ config: false })` skips the option. Arrays and objects are replaced as a whole.
Unknown keys are ignored. Positional arguments are not filled from config.

The same option key, or a key that occupies a subcommand name, throws `TypeError` when config is
enabled. A broken file, a non-object document, or a file that cannot be read throws
`HackshError` with `detail.kind === "config"`. The detail names the `file` and a `reason` of `parse`, `invalid-shape`, or `read`.
It does not include the file contents or the parser's own message, and reporting it does not print
usage.

`ctx.paths` contains `{ config, cache, data, state }` for the root command name without reading
those directories. Spreading the context with `{ ...ctx }` preserves `paths`.

### Unknown arguments and forwarding

A command rejects unknown options and excess positional arguments before its `run` handler or
schema transforms execute. For ordinary commands, declare the accepted arguments in `args`;
there is no need to inspect `rawArgs.unknown` manually. Errors are `HackshError` instances with
`detail.kind === "validation"`, with each rejected token in `detail.issues[].arg`.

Everything after `--` is always collected unchanged in `rawArgs.passthrough`, independently of this policy.
Use that explicit boundary when forwarding arguments to another executable:

```ts
const forward = defineCommand({
  name: "git-forward",
  async run({ exec, rawArgs, output }) {
    const { stdout } = await exec("git", rawArgs.passthrough);
    output.println(stdout);
  },
});
// git-forward -- status --short
```

For a wrapper that also accepts undeclared arguments before `--`, set `allowUnknownArgs: true`:

```ts
const wrapper = defineCommand({
  allowUnknownArgs: true,
  async run({ rawArgs, exec }) {
    await exec("some-tool", [...rawArgs.unknown, ...rawArgs.passthrough]);
  },
});
```

`rawArgs.unknown` preserves the order of unknown option tokens and excess positional values. Unknown
options do not consume a following value: if the schema has an unfilled positional slot, that
value fills it. Known options are still parsed and validated. Use `--` when a child's arguments
must not be interpreted by this command. A handler that does not use `rawArgs.passthrough` ignores those
arguments; commands that require rejecting them can check `rawArgs.passthrough.length` explicitly.

`allowUnknownArgs` defaults to `false`, inherits down the selected subcommand route, and can be
overridden by each child. A child's setting does not change validation of its parent's arguments.
Definitions are not mutated, so reusing a child under another root does not retain inherited settings.
Standalone `parseArgs` uses the supplied command's setting and does not resolve a parent route.
Its result carries the same `rawArgs.unknown` and `rawArgs.passthrough` tokens.

Once routing succeeds, help and root version output take precedence over argument validation,
including unknown arguments. Routing errors such as an unknown subcommand still fail. A child's
undeclared `--version` is an unknown argument, since the version builtin belongs to the root.

## Subcommands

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
    migrate: defineCommand({
      hidden: true,
      run() {
        // Internal or deprecated command, still callable as `worktree migrate`.
      },
    }),
  },
  async run() {
    // Runs only when no subcommand is selected.
  },
});
```

The root command passed to `runCommand`, `runMain`, `runTestCommand`, or `explainCommand` must
define a `name`; otherwise the call is a type error and throws `TypeError` at runtime. A subcommand's name is its `subCommands`
key. Its own `name` is not used inside the tree (it only names the command when you pass it
standalone, such as to `parseArgs`). Command `name` values (when provided) and `subCommands` keys
must be kebab-case: lowercase ASCII
letters, digits, and single internal hyphens starting with a letter
(`/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/`, such as `my-cli`, `run-migrations`, or `v2`).

Root options belong to the root command. Write them before a subcommand or after it.
`worktree --repo owner/repo new --name feature` and `worktree new --repo owner/repo` both set
`repo`. A descendant reads those named options as `rootArgs`. Options defined on an intermediate
command stay on that command. A selected subcommand prevents the parent `run` handler from running.
`worktree new --help` displays help for `new` and lists root options under `ROOT OPTIONS`. Set
`hidden: true` on a subcommand to omit its name and description from its parent's help listing,
including usage shown for an unknown command. Hidden commands remain available by name (and any
aliases) and their own `--help` output remains available. If every subcommand is hidden, help keeps
the generic `<COMMAND>` syntax but omits the empty `COMMANDS` section.

Set `alias` to a string or string array on a child command (for example, `alias: ["i", "add"]`) to
accept alternative names under its parent. Aliases follow the same kebab-case rule and cannot
collide with sibling canonical names or aliases (including hidden subcommands) under the same
parent; an `alias` on the root command is ignored. Invoking a subcommand through an alias uses its
canonical name in `commandPath`, environment variable names, config keys, help output, and errors
without mutating `argv`. Parent help lists aliases inline as `install (i, add)`, and
`describeCommandTree` records them on `aliases` (omitted when empty).

A command may define both `positionals` and `subCommands`. When routing, an exact match against a
subcommand key (including hidden subcommands) wins and descends into that subcommand: the parent's
named options still apply and are validated, while its `positionals` are skipped. Otherwise, the
tokens are parsed as positional arguments of the command itself. Commands that combine `positionals`
and `subCommands` cannot use object-level checks or transforms on `args` (such as `.refine()`,
`.superRefine()`, `.transform()`, or `.pipe()`); use field-level checks or validate in `run`
instead. Help displays the synopsis as `... [OPTIONS] <ARG> | <COMMAND>` alongside both `ARGUMENTS`
and `COMMANDS` sections.

## The run context

Every `run` handler receives a `CommandContext` with:

- `args` — validated output inferred from the command's `args` schema.
- `rawArgs` — the unparsed CLI argument tokens (`RawArgs`): the selected command segment (`argv`),
  accepted unknown tokens (`unknown`), and tokens after `--` (`passthrough`). For a routed child,
  `rawArgs.argv` excludes root options and subcommand names. This is not standard input (`stdin`)
  or prompt input.
- `rootArgs`. The root command's named options, without positional arguments. Every command in the
  run receives that value. Omit the `rootArgs` schema to type it as `unknown`. Set `rootArgs` to
  the root schema to infer the named output.
- `command` is the original definition for the selected command. A subcommand's `name` is not
  changed, even when the CLI invokes it by its key.
- `commandPath` — subcommand keys from the invocation root to this command. It is empty at the root.
- `renderUsage()` — help text for this command as invoked, including the full synopsis, environment
  variable names, and root options.
- `showUsage({ printer, stream })` — prints that help. Omit `printer` to use the invocation
  printer. `stream` defaults to stdout.
- `exec` — runs external commands under the invocation's environment, printer, and cancellation.
- `output` — writes the command's results to stdout through the invocation's printer.
- `logger` — emits structured log records to stderr through the invocation's printer.
- `prompt` — requests interactive `select`, `autocomplete`, `confirm`, or `text` input.
- `wait(work, { message })` — shows a spinner on stderr while `work` runs and returns its result.
- `signal` — an `AbortSignal` for the invocation.
- `paths` — config, cache, data, and state directories for the root command name.
- `data` — the value for this call. `defineCommand` types it as `unknown`.
  `defineCommandWith<Data>()` types it as `Data`. Pass it to `runCommand` or `runMain`. The
  command definition does not store it, so repeated and overlapping calls can pass different values.

```ts
import { defineCommandWith, runCommand } from "hacksh";

interface AppData {
  tenant: string;
}

const defineAppCommand = defineCommandWith<AppData>();
const main = defineAppCommand({
  name: "tenant-report",
  async run({ data, logger }) {
    logger.info("Tenant {tenant}", { tenant: data.tenant });
  },
});

await runCommand(main, [], { data: { tenant: "acme" } });
```

### External commands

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

#### Working with captured output

Use `stdout` directly for a single value such as a commit ID or repository path. Do not call
`.trim()` on paths: surrounding whitespace can be part of the name. `exec` already removes one
final LF or CRLF; it preserves other whitespace and NUL separators.

Interpret structured output according to the child command’s format. If it offers JSON, request
that format and parse it with `JSON.parse` (and a Zod schema when validation is needed). For Git’s
`--porcelain -z` output, keep the NUL delimiters and parse the records in a named, application-specific
helper. Splitting that format on newlines would break paths containing newlines. hacksh does not
parse Git records or infer whether stdout is text, JSON, or a list.

#### Execution options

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

Before starting a child, `exec` sends an `exec` event to the invocation's `Printer`. The event has
`phase: "start"`, `command` (`file`, `args`, and `cwd` when set), `stdio`, and `interactive`. It does
not include `env` or `input`. The built-in renderer writes the command line to stderr with a `$`
prefix and shows `cwd` when set. Pass `display: false` to suppress the `exec` event. Pass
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
The built-in renderer marks that line with `#` instead of `$`. Omit `dryRun`, or pass `false`, to keep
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
is sent through the printer as an `exec-output` event (`stream`, `text`). The built-in renderer
writes `│  text` to stderr above any active spinner or prompt. `"print"` does not take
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

### Command output

Every `run` context has an `output` for the data the command produces, kept apart from progress
and diagnostics on `logger`. `print(text)` writes text exactly as given, `println(text)` adds a
newline, and `json(value)` writes a JSON value.

```ts
const report = defineCommand({
  name: "report",
  async run({ logger, output }) {
    logger.step("Collecting commits");
    output.print(renderTable(rows)); // already ends with a newline
    output.println(`${rows.length} rows`);
    output.json({ rows });
  },
});
```

These methods send `output` events to the invocation's printer. The built-in renderer writes text
to stdout unchanged and writes normalized JSON values with two-space indentation. Neither a
non-empty `CI` value nor a non-TTY stdout changes that format.

`run` return values are exit codes, never command output. Use `output` for data, or keep reusable
domain functions separate from the handler. `runMain` and `runCommand` report thrown `HackshError`
instances on stderr. `runCommand` rethrows other exceptions; `runMain` reports them as unexpected
errors and exits with 1.
Output that was written before a failure stays written. Like logger calls,
`output` calls do not need to be awaited and are drained before execution finishes. Writing to
`process.stdout` or `console.log` directly bypasses the printer, the terminal mode, and any `stdout`
writer given to `runMain` or `runCommand`.

### Structured logging

Use `logger({ printer })` from `hacksh/logging` to choose a standalone renderer.

```ts
import { logger, pretty } from "hacksh/logging";

const log = logger({ printer: pretty() });
try {
  await log.step("Build", () => log.info("Compiling"));
} finally {
  await log.flush();
}
```

- `plain()` writes lines directly without loading React or Ink. Use
  `plain({ color: false })` to disable ANSI colors.
- `pretty()` uses Ink on interactive terminals. Press `p` to switch between the
  tree and the same lines as `plain()`. Color is independent of this choice.
  In CI or when stdin or stderr is redirected, it falls back to linear output.
  Call `flush()` to restore the terminal and leave the log lines in scrollback.
  The next write starts a new view.

For CLI printers, `plain()` from `hacksh/printer` accepts all CLI events.
The existing `createPrettyPrinter()` retains its linear behavior.

A custom `LogPrinter`
receives only log events and can write synchronously or return a promise.

```ts
import { createLogger, type LogPrinter } from "hacksh/logging";

const printer: LogPrinter = {
  print({ record }) {
    console.error(record.level, record.message);
  },
};
const log = createLogger(printer, ["build"]);
const api = log.group("API");
await api.step("Compile", () => api.info("Compiling"));
api.info("Ready");
await log.flush();
```

Each group persists and has no end event. Each callback step has its own ID, even when
concurrent steps share a name. Derived loggers from `with()` and `getChild()` share the
active step. The callback's return value or exception passes through `await log.step()`.

Standalone loggers submit all levels by default. Use `filterLogPrinter(printer, "info")`
to set a threshold. Call `flush()` on the root to wait for records from all its children.
Output errors leave application code running. Each flush rejects with the first output
error if one occurred. For files, flush before closing the printer and always close it,
including on failure.

```ts
import { createFileLogPrinter, createLogger } from "hacksh/logging";

const file = createFileLogPrinter({ dir: ".logs" });
const log = createLogger(file);
try {
  log.info("Ready");
  await log.flush();
} finally {
  await file.close();
}
```

The built-in file printer from `hacksh/logging` writes synchronously by default.
This blocks the event loop during file I/O, but a completed write survives an immediate
`process.exit(1)` or an uncaught exception. For high-volume logging, use
`createFileLogPrinter({ file: "app.jsonl" }, { mode: "async" })`. With asynchronous
printers, await `log.flush()` before exiting. Prefer setting `process.exitCode` over
calling `process.exit()` while writes are pending.

Built-in level filters share the file printer's queue. Calling `close()` waits for
accepted records. Use `flush()` to detect write errors.

Inside a CLI, hacksh uses asynchronous file output and manages flushing and closing
automatically on normal completion.

Every `run` context has a `logger`. Its `trace`, `debug`, `info`, `warn`, `error`, and `fatal`
methods emit structured records through the invocation's printer. `step` and `success` are
info-level records with a distinct semantic kind for presentation. Placeholders in braces use the
record's properties. By default the primary output shows `info` and higher levels (`"info"`);
pass `logLevel` on `runMain` or `runCommand` to set the primary output's minimum log level. A non-empty `<CLI_NAME>_LOG_LEVEL`
overrides that option. For a root named `my-cli`, set `MY_CLI_LOG_LEVEL`. Log levels are case-sensitive
and accept `warn` as an alias for `warning`. Thrown command errors are not log records and
the log threshold does not filter them.

An invalid non-empty `<CLI_NAME>_LOG_LEVEL` is a `HackshError` with `detail.kind === "usage"` and
`detail.reason === "invalid-environment"`. `runMain` and `runCommand` report only the error through the printer
(stderr by default) or pass the error to `onError` if provided. `runMain` exits with code 2, and
`runCommand` resolves to 2.

```ts
const deploy = defineCommand({
  name: "deploy",
  async run({ logger }) {
    const log = logger.with({ app: "web", env: "prod" });
    log.step("Deploying {app} to {env}");
    log.getChild("upload").debug("Uploaded {files} files", { files: 12 });
    log.success("Deployed {app}");
  },
});
```

To also write logs to a file or to a per-invocation file inside a directory, pass `log` on
`runMain` or `runCommand` (one destination or an array), or set `<CLI_NAME>_LOG_FILE` /
`<CLI_NAME>_LOG_DIR` (for example `MY_CLI_LOG_FILE` / `MY_CLI_LOG_DIR` when the root command has
`name: "my-cli"`):

```ts
await runMain(deploy, {
  logLevel: "info",
  log: [
    { dir: ".logs", level: "debug" },
    { file: "latest.log", append: false, format: "text" },
  ],
});
```

Each destination specifies either `file` (single file, `append` defaults to `true`) or `dir` (one
file per run, with collision-avoiding `<date>-<seconds>-<category>-<pid>.<ext>` filenames by default or a
custom `filename` string/builder). `format` defaults to `"jsonl"` (one normalized `LogRecord` JSON
object per line) and also supports ANSI-free `"text"`. Each destination has its own `level`
threshold (defaulting to `"trace"`) and creates its file lazily on the first matching log record.

Properties passed to an individual call override properties bound by `with`. `getChild` appends a
category segment; hacksh automatically starts the category with the named root's `name` and the
`subCommands` key of each resolved subcommand (a subcommand's own `name` is not used). Missing placeholders, and placeholders whose values cannot be converted to text,
remain unchanged without discarding their properties. Passing an `Error` to `error` or `fatal`
uses its message and adds a canonical, schema-free error summary as `properties.error`. Error
values nested in other log properties are summarized the same way before custom printers receive
the event.

Each `log` print event contains a `record` with `level`, `kind`, `category`, interpolated `message`,
template `rawMessage`, merged `properties`, and a numeric `timestamp`. Logger calls do not need to
be awaited: they use the invocation's serialized output queue, which is drained before execution
finishes. A printer failure rejects the invocation without changing a successful `run` value.

### Interactive input

Every `run` context has a `prompt` with `select`, `multiselect`, `autocomplete`, `confirm`, `text`, and `password` methods. Interactive input
is separate from `logger`: prompts share the invocation's selected printer, serialized output queue,
terminal lock, terminal mode, and abort signal.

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
    const release = await prompt.text({
      message: "Release name",
      placeholder: "v1.2.3",
      validate: (value) => (value.length === 0 ? "A release name is required" : undefined),
    });
    logger.success("Deploying {release}", { release });
  },
});
```

Select values retain their literal union type. Arrow keys change the selected choice, Enter accepts
it, and `initialValue` controls the initial selection. Confirm accepts `y`, `n`, or Enter; Enter
uses `initialValue` when supplied and otherwise means no. Text displays its placeholder without
using it as input, supports editing, and repeats the prompt only when `validate` returns a nonempty
message; `""` means valid. Backspace removes one Unicode code point. Input pasted after a selection
or confirmation is retained for the next sequential prompt instead of being discarded.

Use `password` for secret input and `multiselect` for choosing multiple options:

```ts
const token = await prompt.password({ message: "API token" }); // string

const targets = await prompt.multiselect({
  message: "Packages",
  options: [{ value: "cli" }, { value: "core" }],
  initialValues: ["core"],
  min: 1,
}); // ("cli" | "core")[]
```

`password` hides all typed characters (including length) during input and on the submitted line,
emits no per-keystroke print events, and never includes the value or its length in `PromptState`,
`PrintEvent`, errors, logs, or `StubPrompter.calls`. Backspace removes one trailing grapheme
cluster (same as `text`), control characters are ignored, and Enter submits the input while
preserving empty strings and leading/trailing whitespace. Unlike other prompts, `password` does
not retain type-ahead: when it settles (on Enter, Ctrl-C/Escape, or Ctrl-D), it discards queued
keys and performs a best-effort drain while raw mode is still active (waiting for 25 ms of idle
input, capped at 250 ms total) to drop trailing bytes from a paste before restoring the terminal.
Bytes arriving after that window are delivered to later prompts. If you pass the returned secret
to `exec`, pass it in `redact` so child output and logs stay redacted.

`multiselect` shares `options`, `label`, `hint`, and `sortBy` with `select`, returns selected values
in display order, and accepts `initialValues` (default `[]`), `min` (default `0`), and `max`
(default `options.length`). Arrow keys move the cursor, Space toggles the focused choice, and Enter
submits. Unselecting is always allowed; attempting to submit below `min` or add past `max` warns and
continues. Invalid bounds or unknown/duplicate/excess `initialValues` fail before input with
`invalid-options`.

Use `autocomplete` for a searchable single choice:

```ts
const environment = await prompt.autocomplete({
  message: "Environment",
  placeholder: "Type to filter…",
  options: [
    { value: "production", label: "Production", priority: 20 },
    { value: "staging", label: "Staging", hint: "safe default", priority: 10 },
  ],
  sortBy: (item) => item.priority,
}); // "production" | "staging"; displays Staging before Production
```

Autocomplete filters labels (falling back to values) by case-insensitive substring,
preserving the configured option order rather than ranking matches. An empty query
shows all options, initially with none selected. Down enters selection at the first
match; Up/Down move without wrapping. Up at the first match or Escape returns to
editing. Typing or Backspace while selecting edits the query and returns to input.
Enter submits only a selected match; it does nothing while editing or with no matches.
Backspace removes one grapheme cluster. Escape while editing and Ctrl-C cancel.
The placeholder is display-only, reappears when the query becomes empty, and remains
until the terminal delivers committed input; OS IME composition is not observable.
The pretty printer anchors the real cursor at the input end, including wrapped input.

`select`, `multiselect`, and `autocomplete` accept `sortBy: (item) => string | number`. The
callback receives the complete inferred option item, including custom fields such
as `priority`; the prompt still returns only its `value`, preserving literal types.
Without `sortBy`, options retain their definition order. With it, keys are computed
once per option at prompt startup and sorted ascending, stably: equal keys retain
definition order, and the original array is never reordered. Autocomplete filtering
preserves this sorted order without recomputing keys. `initialValue` on select
chooses a value in the sorted list without changing that order.

Numeric keys use numeric order; strings use locale-independent UTF-16 lexical
order, not locale-aware collation or numeric-string ordering. All keys in one
prompt must have the same type. Invalid keys (including `NaN`) or mixed types
produce `HackshError` (`detail.kind === "prompt"`, `reason: "invalid-options"`); a thrown callback
produces `input-error` with the original error as `cause`.
Explicit option types take the whole item type, for example
`SelectOptions<{ value: "staging" | "production"; priority: number }>`.

Input prompts require TTY stdin and stderr and an unset or empty `CI`, regardless of the printer.
Stdout does not matter: prompts render on stderr, so `my-cli | jq .` still prompts on the terminal.
In a non-interactive invocation, an input prompt rejects with `HackshError` (`detail.kind === "prompt"`,
`reason: "non-interactive"`) without waiting for input, even if a default is available. `initialValue` only
sets the initial selection or the answer Enter accepts; it is not a fallback for non-interactive mode. Its
`detail.nonInteractiveReason` names the first cause that applies: `ci` (`CI` is set), `stdin-not-tty`, or
`stderr-not-tty`, and the message says the same, for example
`Cannot request text input because standard input is not a terminal: Name`.
The detail's `reason` and `prompt` fields identify why input failed and the prompt's
`kind`, `message`, and select/autocomplete `choices`. Reasons distinguish `non-interactive`, `cancelled`,
`aborted`, `eof`, `overlapping`, `invalid-options`, `input-error`, and `printer-error`. Ctrl-C and
Escape cancel (except Escape from autocomplete selection, which returns to editing);
`runMain` reports cancellation and exits with status 130. A prompt that starts or is
waiting after the invocation's `signal` aborts fails with `aborted` and the signal's reason as its
`cause`. Only one prompt may be active in an invocation. Input listeners and raw terminal mode are
restored after every outcome.
Failed prompts emit a non-visible `closed` prompt state through the same printer before rejecting,
so callers that catch cancellation, EOF, input, or printer errors do not leave stale terminal UI.

Active pretty prompts draw on stderr and redraw in place rather than appending a block for every
key. A completed prompt collapses to one result line. If a logger or output event arrives while a
prompt is active, the printer removes the prompt, renders the event on its own stream, and then
redraws the current prompt state. Physical rows are calculated from explicit newlines, ANSI-free
Unicode display width, and `stderr.columns`, including terminal wrapping. When a custom output writer does not expose a
positive `columns` value, the renderer conservatively counts explicit lines only.

### Waiting for work

Use the context's `wait` to display a spinner in the left rail while a callback runs:

```ts
const data = await wait(() => fetchData(), { message: "Fetching data" });
```

`wait` is not an input prompt: it does not read input and works in non-interactive invocations.
Pass a non-empty `message` in the second argument. The callback may return a value or a
promise; `wait` infers and returns its result, and propagates its thrown error unchanged.
`wait` sends `active` and `closed` events of `type: "wait"` to the invocation's printer.
Interactive waits include animation frames. Non-interactive waits still run the callback but omit
frames, so the built-in renderer writes a static message to stderr.

Logger and output events remain visible during the wait. The built-in renderer replaces an animated
wait with the original message and a success or failure mark. Use `end: "vanish"` to clear the
animated display without leaving a line.
With `printer: createPrettyPrinter({ symbols: "ascii" })`, the spinner and rail use ASCII. Only one prompt or wait may be
active per invocation. A wait started while a prompt, another wait, a stdin read, or a
terminal-owning external command holds the terminal rejects with an `Error` that names the owner;
input prompts and terminal-owning commands started during a wait fail with `overlapping`. Captured
`exec` calls remain available. An empty `message` or a non-function callback rejects with a
`TypeError`.

Wait does not read stdin or enable raw mode. An invocation abort stops the animation
and closes the display, but still awaits the callback and retains the terminal lock
until it settles. Pass the command context's `signal` to cancellable work. If the
callback rejects, its error takes precedence; otherwise an aborted wait rejects with
the signal's `reason`. Printer failures similarly close the display and rethrow the printer's
error once the callback settles.

Custom printers receive a `WaitState` in each `{ type: "wait", wait }` event. `frame` is
present for animated waits (including their closing event), and absent for static
waits. The closing state carries `end` when the caller passed it and `failed: true` when the work
threw or the wait was aborted. `wait` always uses the built-in implementation, including under
`runTestCommand`, where the invocation is non-interactive and the callback runs directly.

### Standard input

`context.stdin` reads the invocation's stdin stream. `runCommand` and `runMain` use the `stdin`
option when you pass one, and `process.stdin` otherwise. `isTTY` is `Boolean(stdin.isTTY)` on that
stream.

```ts
const payload = await stdin.readJson(z.object({ name: z.string() }));
```

```ts
const records = [];
for await (const record of stdin.readJsonLines(z.object({ name: z.string() }))) {
  records.push(record);
}
```

`readText()` returns the decoded text, including `""` when the stream is empty or has already
ended. If the stream is destroyed or closes before it ends, the read rejects with `input-error`.
`readLines()` splits on
`\n` or `\r\n` and does not yield an extra empty line after a final newline. `readJson()` rejects
empty or whitespace-only input. `readJsonLines()` skips blank lines. JSON is parsed as-is, with no
event envelope removed. A schema failure rejects with `invalid-value` and `issues`. A JSON Lines
failure includes the 1-based `line`.

A terminal rejects every read unless you pass `{ allowTTY: true }`. As with `Response.text()`,
the first read consumes stdin, whichever method it uses. A later read rejects with `consumed`, even
when the first read reached EOF or returned `""`. A second read that starts while the first is still running
rejects with `overlapping`, as does a read while a prompt or a terminal command holds the terminal.

Reading from a terminal is an input mistake, so a `tty` error makes `runCommand` and `runMain` exit
with 2 and print a message that asks for piped or redirected input, without usage. `consumed` stays
a programming error with exit code 1, as do `empty` and the other reasons.

`prompt` and `exec(..., { stdin: "inherit" })` do not wait. They reject while a read holds the
terminal. After a read that reaches EOF, an inherited stdin command can run. After a read that
stops early, or is aborted, inherited stdin stays rejected. The invocation `signal` aborts a read
with `aborted` and `cause` set to `signal.reason`. Listeners are removed and the stream is paused.
It is not destroyed.

### Cancellation and exit status

Handlers return `number | void | Promise<number | void>`. A returned integer from 0 through 255
is the exit code; `undefined` (including a handler with no return) means 0. Other values, including
fractions, `NaN`, infinities, out-of-range numbers, and non-numbers, cause a `TypeError`: a
programmer error that `runCommand` rejects with and never passes to `onError`.
`runCommand` always returns `Promise<number>`: it resolves to the selected handler's exit code,
0 for help or version, or the exit code of a reported `HackshError` (see below). It rejects with
other thrown values unchanged. It does not print return values or exit the process.

```ts
const health = defineCommand({
  name: "health",
  async run({ signal }) {
    const response = await fetch("https://example.com/health", { signal });
    return response.ok ? 0 : 2;
  },
});

const exitCode = await runCommand(health, []); // number
```

`runMain` drains output before applying the exit code. For 0 it sets `process.exitCode = 0`
and lets the process finish naturally, whether the handler returns 0 or throws
`new HackshError("", { kind: "exit", exitCode: 0 })`. For a nonzero code it calls `process.exit(code)`.
Returning a nonzero code does not report an error or call `onError`.
Invalid returns cause a `TypeError`. `runCommand` rejects with it; `runMain` reports it as an
unexpected error and exits with 1 (see below).

Every `run` context has a `signal`, an `AbortSignal` for that invocation. `exec` calls and prompts
already follow it; pass it to `fetch` and other APIs that accept one. Cancellation is cooperative:
hacksh does not stop code that ignores the signal.

```ts
import { defineCommand, HackshError, runCommand } from "hacksh";

const check = defineCommand({
  name: "check",
  async run({ signal }) {
    const response = await fetch("https://example.com/health", { signal });
    if (!response.ok) {
      throw new HackshError(`Health check returned ${response.status}`, {
        kind: "exit",
        exitCode: 2,
      });
    }
  },
});

const controller = new AbortController();
await runCommand(check, [], { signal: controller.signal });
```

`runCommand` accepts a `signal` option and never listens for process signals or exits. If that
signal is already aborted, `runCommand` rejects with its reason without calling `run`; aborting it
later aborts the context's `signal`.

`runMain` listens for `SIGINT` and `SIGTERM` while it runs and removes those listeners before it
returns or exits. The first signal aborts the invocation with an `AbortError` named after the
signal. When `run` returns, throws a `HackshError`, or rejects with that exact signal reason,
output is drained and the process exits with 130 for `SIGINT` or 143 for `SIGTERM`. An unrelated
exception thrown after the signal is reported as an unexpected error and the process still exits
with the signal's status. Output failures still reject instead of being converted to a signal exit.
A second signal while the invocation is pending exits immediately with that signal's status.

Alternatively, throw `new HackshError(message, { kind: "exit", exitCode })` to choose an exit status from 0 to 255.
`runMain` prints a non-empty message as an ordinary CLI error and prints nothing when the message
is empty (`""`). If provided, `onError` receives the error instead of the default reporting.
`runCommand` reports it the same way and resolves to its exit code instead of exiting.

`runMain` exits with, and `runCommand` resolves to, 2 for `usage` and `validation` errors,
2 for a `stdin` error with reason `tty`, 130 for a cancelled prompt,
and 1 for other `HackshError` instances, including the other stdin reasons. For
example, running a root that has subcommands but no `run` without arguments reports a
`missing-command` error with usage and gives 2.

`runMain` also handles values that are not `HackshError`: a plain `throw new Error("boom")`, an
invalid return such as `300`, a `TypeError` from an invalid command tree or option, and thrown
non-Error values. It prints an error event whose summary has `kind: "unexpected"` and only the
error's `name` and `message` (`■  boom` in the built-in renderer), then exits with 1. `onError`
does not receive these errors. The stack follows as a `debug` log record with the error summary in
its `error` property, so the default `info` level hides it. Set `<CLI_NAME>_LOG_LEVEL=debug`, pass
`logLevel: "debug"`, or write a log file to see it. `runCommand` still rejects with these values.

### Shared execution context

Deep helper functions and workspace packages can read the running command's `logger`, `signal`,
`exec`, and `wait` without threading `CommandContext` through every call signature. Import
`getContext`, `withContext`, and `type HackshContext` from `hacksh/context` (or `hacksh`):

```ts
import { getContext, withContext } from "hacksh/context";

export async function inspectRepo(cwd: string) {
  const { logger, signal, exec, wait } = getContext();
  logger.debug("Inspecting repository", { cwd });
  signal.throwIfAborted();
  return wait(() => exec("git", ["status", "--short"], { cwd }), {
    message: "Scanning workspace",
  });
}

// Narrow the logger or attach a scoped timeout for a subtree of async work:
await withContext(
  {
    logger: getContext().logger.getChild("sync"),
    signal: AbortSignal.timeout(5_000),
  },
  () => inspectRepo("./repo"),
);
```

- Call `getContext()` inside functions rather than at module load time so it resolves the active
  invocation context.
- `withContext(patch, fn)` overrides only the fields given in `patch` and inherits the rest from
  the enclosing scope across `await` boundaries. When `patch.signal` is set, it is combined with
  the parent signal via `AbortSignal.any` so Ctrl-C or broken-pipe cancellation is preserved, and
  `exec` and `wait` follow the combined signal unless also overridden.
- Outside `runCommand`, `runMain`, `runTestCommand`, and `withContext` (such as unit tests or
  standalone scripts), `getContext()` returns fallback implementations: a silent no-op `logger`
  (including `.with()` and `.getChild()` chains), an un-aborted `signal`, and silent `exec` and
  `wait` helpers.
- In unit tests, use `withContext` to inject a test `exec`, `logger`, `wait`, or `signal` into
  helpers directly, or test full commands with `runTestCommand` and `createStubExec`:

```ts
import { withContext } from "hacksh/context";

await withContext({ exec: fakeExec, logger: testLogger }, async () => {
  await inspectRepo("/tmp/demo");
});
```

## Pipe commands

A command that reads JSON from stdin or writes JSON to stdout declares that contract with
`definePipeCommand`, so a pipe such as `list-packages | only-public | publish` stays typed and
protected. `definePipeCommand` and `definePipeCommandWith<Data>()` take the same options as
`defineCommand` and `defineCommandWith<Data>()`, plus `input` and `output` descriptors. Omit an
end the command does not use.

- `pipe.json(schema, { empty?: boolean })` is one JSON value.
- `pipe.jsonLines(schema)` is one compact JSON value per line.

The result is an ordinary command. It fits in `subCommands` and works with `runCommand`, `runMain`,
and `runTestCommand`. A parent's pipe contract is not inherited by its children.

The `run` context drops `output`, `stdin`, `prompt`, and `showUsage`, so nothing else writes to
stdout or reads stdin. The other members stay. The context gains `input` when the command declares
one and `emit` when it declares an output. `run` still returns only an exit code.

| Declaration         | `input`                                               | `emit(value)`                  |
| ------------------- | ----------------------------------------------------- | ------------------------------ |
| omitted             | absent; stdin is never read                           | absent                         |
| `pipe.json(S)`      | the validated `z.output<S>`, read before `run` starts | validates and writes one value |
| `pipe.jsonLines(S)` | `AsyncIterable<z.output<S>>`, validated line by line  | validates and writes one line  |

`emit` returns a promise: await it so a slow reader applies backpressure. It validates the value
with the schema, then serializes it strictly. Finite numbers, strings, booleans, `null`, dense
arrays, and plain objects are allowed, and object keys whose value is `undefined` are omitted.
`bigint`, `Date`, non-finite numbers, getters, `toJSON`, and cycles are rejected. A rejected value
is never written. A command that declares `pipe.json` output must `emit` exactly once before it
exits with 0, or at most once when it sets `empty: true`. A non-zero exit may emit nothing.

```ts
import { z } from "zod";
import { definePipeCommand, pipe, runMain } from "hacksh";

const guard = definePipeCommand({
  name: "guard",
  input: pipe.json(HookInput),
  output: pipe.json(HookResponse, { empty: true }),
  args: z.object({ strict: z.boolean().optional() }),
  async run({ input, emit, args, logger }) {
    const verdict = evaluatePolicy(input, args.strict);
    if (verdict.allow) return 0; // empty: true allows a silent success
    logger.warn(verdict.reason); // stderr
    await emit({ decision: "block", reason: verdict.reason });
    return 2;
  },
});

await runMain(guard, {
  exitCodes: { usage: 1, stdin: 2, pipe: 2, error: 1, unexpected: 2 },
});
```

A command that only produces, filters, or consumes records uses `pipe.jsonLines` on one or both
ends.

```ts
const listPackages = definePipeCommand({
  name: "list-packages",
  output: pipe.jsonLines(PackageSchema),
  async run({ emit, logger, signal }) {
    for await (const pkg of scanPackages({ signal })) {
      logger.info(`found ${pkg.name}`); // stderr
      await emit(pkg);
    }
  },
});

const onlyPublic = definePipeCommand({
  name: "only-public",
  input: pipe.jsonLines(PackageSchema),
  output: pipe.jsonLines(PublicPackageSchema),
  async run({ input, emit }) {
    for await (const pkg of input) {
      if (!pkg.private) await emit({ name: pkg.name, version: pkg.version });
    }
  },
});

const publish = definePipeCommand({
  name: "publish",
  input: pipe.jsonLines(PublicPackageSchema),
  async run({ input, exec, logger }) {
    let count = 0;
    for await (const pkg of input) {
      await exec("npm", ["publish", pkg.name], { stdout: "print" });
      count += 1;
    }
    logger.info(`published ${count} packages`);
  },
});
```

A command that declares an output cannot run `exec(..., { stdout: "inherit" })`: the child would
write into the same stdout, so the call fails with reason
`overlapping` (a `HackshError` with `detail.kind === "exec"` unless `reject` is `false`). Use `stdout: "print"` to show a child's output on stderr, or the default `"pipe"` to
capture it. `stderr: "inherit"` is allowed.

When the downstream reader closes the pipe (`EPIPE`), later `emit` calls reject, and the run stops
without an error report. A `pipe.jsonLines` command that was cut short exits with 0. A `pipe.json`
command that had not yet written its value fails with a `HackshError` (`detail.kind === "pipe"`,
`reason: "disconnected"`), even if `run` caught the rejection and returned 0. An explicit non-zero exit code
is kept.

### Check a pipe before running it

`checkPipe(upstream, downstream)` is a compile-time check that the output of one command fits the
input of the next. It compares the types of the declared ends, so a pair that does not fit fails
type checking. It returns nothing and does nothing at runtime.

```ts
import { checkPipe, defineCommand } from "hacksh";

const cli = defineCommand({
  name: "agent-tools",
  subCommands: { guard, "list-packages": listPackages, "only-public": onlyPublic, publish },
});

checkPipe(listPackages, onlyPublic);
checkPipe(onlyPublic, publish);

// @ts-expect-error `publish` declares no output
checkPipe(publish, onlyPublic);
```

A pair fits when the framing matches (`json` can feed `json` or `jsonLines`, and `jsonLines` can
feed only `jsonLines`), the upstream schema's `z.output` type is provably serializable as strict
JSON, and that `z.output` type is assignable to the downstream schema's `z.input` type. These are
type errors:

- a required downstream key that the upstream lacks or declares as optional
- a key or value of a different type
- an upstream output type that cannot be proven serializable as strict JSON (`Date`, `bigint`,
  `symbol`, `function`, top-level or array-element `undefined`, `Map`, `Set`, `RegExp`, objects
  with `toJSON` or non-brand symbol keys, `any`, `unknown`, `z.looseObject(...)`, or a union or
  nested field containing any of them)
- `jsonLines` output into `json` input
- an upstream without `output`, or a downstream without `input`
- a command made by `defineCommand`, or a pipe command widened to `CommandDef`

Convert non-JSON values explicitly on the upstream schema or narrow open payloads to `z.json()`
before piping:

```ts
// Before: z.date() -> z.date() (rejected by checkPipe and strict JSON serialization)
// After:  transform Date to an ISO string upstream and accept string downstream
const emitAt = definePipeCommand({
  output: pipe.json(z.date().transform((value) => value.toISOString())),
  async run({ emit }) {
    await emit(new Date());
  },
});
const readAt = definePipeCommand({ input: pipe.json(z.string()), run() {} });
checkPipe(emitAt, readAt);
```

Extra upstream keys, Zod `.brand()` schemas, and missing downstream keys that are `optional` or
have a `default` are accepted. As everywhere in TypeScript, an object that shares no key with a
type whose keys are all optional is not assignable to it.

The check sees only types. These mismatches appear when the pipe runs, where `input` and `emit`
still validate every value:

- value constraints such as `.min()` and `.refine()`
- extra keys sent to a `z.strictObject`
- input of `z.coerce` schemas, which is typed as `unknown`
- a `pipe.json(S, { empty: true })` output that sends nothing
- runtime-only strict-JSON failures such as `NaN`, `Infinity`, circular references, sparse arrays,
  getters, class instances structurally identical to plain objects, and structures nested deeper
  than 16 levels

## Output

`runMain` and `runCommand` resolve one terminal mode before command routing, parsing, or execution.
The terminal mode controls color and interaction. Neither setting `CI` nor piping stdout changes
the renderer.

The built-in renderer writes command results, help, and version to stdout. It writes prompts,
waits, logs, errors, and `exec` events to stderr, so a pipe such as `my-cli | jq` receives command
results while prompts and logs remain visible on the terminal. Direct writes such as `console.log` bypass the printer.

The resolved `TerminalMode` has `interactive` and `color` fields. Interaction is enabled only when
`CI` is unset or empty and both stdin and stderr are TTYs; stdout is not considered. When
interaction is disabled, `nonInteractiveReason` is `ci`, `stdin-not-tty`, or `stderr-not-tty`,
checked in that order. `color` has a `stdout` flag and a
`stderr` flag. Each flag is enabled only when `CI` is unset or empty, `NO_COLOR` is unset or empty,
and that stream is a TTY. Logs stay colored on the terminal when stdout is redirected and `CI` is
unset. `RunMainOptions` and `RunCommandOptions` accept `env`, `stdin`, `stdout`, and `stderr` for
embedded or tested invocations.
Custom `stdin` values implement the readable-stream operations `on`, `removeListener`, `resume`,
and `pause`. `isTTY`, `isRaw`, `readableFlowing`, and `setRawMode` describe optional terminal
capabilities. A stream without those readable operations fails with an `input-error` if prompting
is attempted.

For `output.json(value)`, the built-in renderer writes the indented value to stdout without an
event envelope, including under `CI` and when stdout is not a TTY. The renderer normalizes JSON
values the same way the JSONL log file writer does. BigInt values become decimal strings.
Non-finite numbers become `null`.
`undefined`, symbols, and functions receive explicit string markers. Dates and URLs use their
guarded `toJSON` representations. Buffer uses its `{ type, data }` representation. Typed arrays
become arrays. Maps and sets become arrays. Cycles become `"[Circular]"`. ANSI sequences are
removed from keys as well as values. Errors retain their kind, name, message, stack, canonical
cause, validation issues, and independently readable enumerable properties. Unreadable properties
become `"[Unserializable]"`. A throwing `toJSON` falls back to those properties. The text renderer
does not serialize executable command or Zod schema objects.

Text output uses a fixed presentation with semantic marks and a continuation bar. Trace, debug,
info, warning, error, and fatal records each have a distinct mark. Step and success records have
their own marks as well, so meaning does not depend on color. Categories appear before log messages,
and every line of multiline messages, properties, help, and errors remains inside the same visual
block. The default log level hides trace and debug records; `logLevel` or
`<CLI_NAME>_LOG_LEVEL` shows them.

```text
◇  [deploy] Building web
│    files: 12
✔  [deploy] Deployed web
▲  [deploy] Cache was not cleared
```

Text output uses Unicode symbols by default. For ASCII marks and bars, pass
`printer: createPrettyPrinter({ symbols: "ascii" })` to `runMain` or `runCommand`. Color follows the terminal mode. Each event is colored only when its stream
flag is on. Any non-empty `NO_COLOR` disables color, and so does a non-empty `CI`.
The symbol set does not change `output.json`. An invocation does not add automatic start or end
messages. The renderer presents only the semantic events that the command emits.

## Programmatic API and errors

### Entry points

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
[Cancellation and exit status](#cancellation-and-exit-status) for exit codes.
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

### Composable run functions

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

### Printers and events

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
or pass `printer: createPrettyPrinter({})` from `hacksh/printer` for ordinary terminal output.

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
    rootArgs.ascii ? createPrettyPrinter({ symbols: "ascii" }) : undefined,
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
[Waiting for work](#waiting-for-work). Output
events carry `kind: "text"` with `text` or `kind: "json"` with `data`. Printer calls are serialized, may be asynchronous, and are
drained before `runCommand` or `runMain` completes or exits. A printer rejection rejects
`runCommand`.

Use `createPrettyPrinter({ color, symbols, stdout, stderr })` to reuse the built-in text
renderer with custom writable targets. Every option is optional. `color` is one boolean or a
`{ stdout, stderr }` pair; when omitted, each stream is colored by the `resolveTerminalMode` rules,
using `process.env` and whether the stream the printer writes to is a TTY.
`symbols` is `"unicode"` (the default) or `"ascii"`. When `stdout` and `stderr` are both omitted,
the printer writes through the console like the built-in output, so `runMain(cli)` and
`runMain(cli, { printer: createPrettyPrinter() })` print the same thing. When only one is omitted,
that stream is written to `process.stdout` or `process.stderr` directly.
When a run receives `printer`, the printer decides color, symbols, and destinations; the run's
`env`, `stdout`, and `stderr` options do not affect how it renders.
The renderer has no public theme API. Replacing the fixed presentation requires a custom `Printer`.
Wrappers can import `resolveTerminalMode` from `hacksh/printer`. It accepts
`ResolveTerminalModeOptions` (`env`, `stdinIsTTY`, `stdoutIsTTY`, and `stderrIsTTY`) and returns a
`TerminalMode`. It honors `CI` and `NO_COLOR`.

### Standalone parsing and help

For parsing and usage rendering without execution, use the composition APIs. `parseArgs`
parses exactly the supplied command definition and argument segment and resolves to a
`ParseArgsResult`: `args` is the schema output, and `rawArgs` has the same shape as `ctx.rawArgs`
(`argv` is a copy of the supplied segment, `unknown` holds tokens kept by `allowUnknownArgs: true`,
and `passthrough` holds tokens after `--`). It throws `HackshError` (`detail.kind === "validation"`) on failure. It remains asynchronous to support async Zod
refinements and transformations. It does not route subcommands, act on help or version tokens, or
bypass validation; callers that resolve commands themselves must pass the selected command and
its segment. `renderUsage` returns a string synchronously with no output side effects. `showUsage`
omits the printer by default and prints with `createPrettyPrinter()`; pass `printer` to override it. It sends the same text and structured help summary as a usage event,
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
import { createPrettyPrinter } from "hacksh/printer";

const { args, rawArgs } = await parseArgs(main, ["42", "--repo", "owner/repo", "--", "-v"]);
// args is inferred from the schema as:
// { positionals: [string]; repo?: string }
// rawArgs.passthrough is ["-v"]

const text: string = renderUsage(main); // does not write output
await showUsage(main); // built-in pretty printer
await showUsage(main, {
  printer: createPrettyPrinter({ color: false }),
  stream: "stderr",
});
```

### Errors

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

#### Migrating from subclass error APIs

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

### Test a command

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

## Compatibility

### Supported environments and verification

- **Package requirements**: Node.js `>=22.18.0`, ESM (`"type": "module"`), and `zod` `^4.0.0` (peer
  dependency; both `zod` and `zod/mini` are supported through `zod/v4/core`).
- **CI-verified environments**:
  - Ubuntu (`ubuntu-latest`) with Node.js 22 and Node.js 24 runs the full format, lint, type check,
    test, and build suite (`vp run ready`).
  - Ubuntu (`ubuntu-latest`) with the minimum supported version Node.js `22.18.0` runs the
    packed-tarball consumer checks (`pnpm test:packed`): installing the packed tarball, checking
    consumer types against published declarations, running the example suite, verifying public
    entry-point contracts, and packing and installing the `examples/packable-cli` `bin` into an
    isolated project outside the workspace.
- **Not in initial support guarantee**: Windows, macOS, Deno, and Bun are not verified in CI and
  are outside the initial compatibility guarantee.

### Versioning and 0.x breaking changes

While hacksh is on `0.x`, breaking changes that improve the API or CLI ergonomics are not deferred
to `1.0`. Breaking changes may occur relatively frequently across minor releases — check the release
notes before upgrading a minor version.

- **Minor releases** (for example `0.34.0` → `0.35.0`): breaking changes are restricted to minor
  bumps. Release notes document the affected surface and migration examples.
- **Patch releases** (for example `0.34.0` → `0.34.1`): preserve public contracts.

### Public contracts and structured events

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
installs `examples/packable-cli` into an outside temporary project to verify its `bin`.

## Name and acknowledgments

The name comes from 拍手 (_hakushu_), the Japanese word for "clap", as a nod to
[clap](https://github.com/clap-rs/clap), the command-line argument parser for Rust. It is spelled
with _hack_ and _sh_, as in shell.

hacksh draws heavily on [Citty](https://github.com/unjs/citty) for its command API design and
[Clack](https://github.com/bombshell-dev/clack) for its interactive prompts and terminal output.
Many thanks to both projects and their contributors. hacksh uses Zod schemas for argument validation
and type inference, including tuples for positional arguments; it does not guarantee API or behavior
compatibility with Citty or Clack.

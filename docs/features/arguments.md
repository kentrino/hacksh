# Arguments

## Options and flags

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

## Positional arguments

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

## Argument metadata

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

## Environment variables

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

## Config files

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

## Unknown arguments and forwarding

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

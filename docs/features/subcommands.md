# Subcommands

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

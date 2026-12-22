# The run context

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
- `prompt` — requests interactive `select`, `multiselect`, `autocomplete`, `confirm`, `text`, or `password` input.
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

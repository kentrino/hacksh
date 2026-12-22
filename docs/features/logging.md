# Structured logging

Use `logger({ printer })` from `hacksh/logging` to choose a standalone renderer.

```ts
import { logger, createPrettyLogPrinter } from "hacksh/logging";

const log = logger({ printer: createPrettyLogPrinter() });
try {
  await log.step("Build", () => log.info("Compiling"));
} finally {
  await log.flush();
}
```

- `createPlainLogPrinter()` writes lines directly without loading React or Ink. Use
  `createPlainLogPrinter({ color: false })` to disable ANSI colors.
- `createPrettyLogPrinter()` uses Ink on interactive terminals. Press `p` to switch between the
  tree and the same lines as `createPlainLogPrinter()`. Color is independent of this choice.
  In CI or when stdin or stderr is redirected, it falls back to linear output.
  Call `flush()` to restore the terminal and keep the tree in scrollback.
  Folded branches stay folded. Press `p` before flushing to keep chronological lines instead.
  The next write starts a new view.

For CLI events, use `createPlainPrinter()` from `hacksh/printer`.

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

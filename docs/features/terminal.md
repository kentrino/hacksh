# Command output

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

## Choosing a terminal UI

```ts
import { runMain } from "hacksh";
import { pretty } from "hacksh/ui";

await runMain(command, { ui: pretty() }); // Use plain() for linear output.
```

`plain()` writes linear output. `pretty()` uses Ink on an interactive terminal.
In the live Pretty view, press `p` to switch between the tree and the chronological Plain view.
Omitting `ui` keeps automatic selection. Both `runMain` and `runCommand`
manage cleanup and accept only one of `ui`, `printer`, or `selectPrinter`.
The runner supplies the command category and abort signal. `runTestCommand`
uses its own recording printer and does not accept `ui`.
See the [Terminal UI guide](../ui.md) for examples and [Terminal UI Architecture](../ui-architecture.md) for stream handling
and renderer selection.

`runMain` and `runCommand` accept any object implementing `UI` from `hacksh/ui`.
A command handler can use the same display operations as a script.

- `task(title)` opens a branch with nested tasks, status updates, and output lines.
- `notice({ title, tone, details, lines })` shows a diagnostic independently of log level.
- `await raw(text, { stream: "stderr" })` writes preformatted text without a newline
  or an entry in the Outputs panel. The default stream is stdout.
- `await suspend(work)` lends the terminal to another program.
- `capabilities` exposes the rich layout flag and each stream's color and width.

## Standalone terminal UI

Use `hacksh/ui` for scripts that need prompts, logs, progress, and results without
defining a command. Use `plain()` or `pretty()` directly. For a custom event renderer,
pass a printer to `createUI({ printer })`.

```ts
import { pretty } from "hacksh/ui";

const ui = pretty();
try {
  const files = await ui.prompt.multiselect({
    message: "Which files should I read?",
    options: [{ value: "README.md" }, { value: "LICENSE" }],
  });
  const { readFile } = await import("node:fs/promises");
  const contents = await ui.wait(() => Promise.all(files.map((file) => readFile(file, "utf8"))), {
    message: "Reading files",
  });
  ui.logger.success("Read " + contents.length + " files");
  ui.output.json(files);
} finally {
  await ui.flush();
}
```

`ui.prompt` supports `text`, `password`, `confirm`, `select`, `multiselect`, and
`autocomplete`. Finish one prompt or spinner before starting another.
Use `plain({ signal })` or `pretty({ signal })` to cancel standalone interaction with an `AbortSignal`.
When stdin or stderr is redirected or CI mode is active, pretty falls back to
plain, spinners run without animation, and prompts reject with reason
`non-interactive`. Call `flush()` in `finally` to drain writes and restore the terminal.

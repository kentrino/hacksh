# Terminal UI guide

Choose a UI at the application entry point. The command handler uses the
same operations with either UI. Both `runMain` and `runCommand` accept `ui`.

```ts
import { runMain } from "hacksh";
import { plain, pretty } from "hacksh/ui";

// Choose one at the application entry point.
await runMain(command, { ui: pretty() });
// or
// await runMain(command, { ui: plain() });
```

Use `pretty()` for a live view that redraws as work progresses. Use `plain()`
for linear output on every terminal. Both support prompts when stdin and
stderr are interactive. In CI environments, Hacksh disables interaction.
See the [standalone file inspector](../examples/features/src/commands/terminal-ui.ts) for a runnable example.

## API reference

| UI member               | Purpose                                                                           |
| ----------------------- | --------------------------------------------------------------------------------- |
| `logger`                | Record structured diagnostics and timed steps.                                    |
| `output`                | Send results to stdout with `print`, `println` or `json`.                         |
| `prompt`                | Ask for `text`, `password`, `confirm`, `select`, `multiselect` or `autocomplete`. |
| `wait(work, options)`   | Show progress while awaiting a callback and return its result.                    |
| `task(title, options?)` | Open a nested display branch.                                                     |
| `notice(options)`       | Show a diagnostic on stderr regardless of log level.                              |
| `raw(text, options?)`   | Write exact text to stdout or the requested `stream`. Await write errors.         |
| `suspend(work)`         | Give a callback exclusive use of the terminal.                                    |
| `capabilities`          | Inspect input support and output layout.                                          |
| `flush(options?)`       | Close pending tasks, drain writes and release the live view.                      |

Only logger records go to configured log files. Tasks and notices are display
operations. Use the logger for information that must survive a run.

| Field                                        | Meaning                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Notice.title`                               | Required diagnostic heading.                                                       |
| `Notice.tone`                                | Optional `info`, `warning` or `error` styling.                                     |
| `Notice.details`                             | Optional key-value pairs.                                                          |
| `Notice.lines`                               | Optional additional lines of text.                                                 |
| `Capabilities.interactive`                   | Prompts can accept terminal input.                                                 |
| `Capabilities.rich`                          | Rich layouts are available. A plain session can be interactive with this flag off. |
| `Capabilities.stdout`, `Capabilities.stderr` | Each reports `isTTY`, `color` and current `columns` (undefined if unknown).        |

All factories accept `category` for the standalone logger and `signal` for
cancellation. A command supplies its own category and signal. `plain()` also
accepts `stdout`, `stderr`, `color` and `symbols`.

## Tasks and terminal access

```ts
import { pretty } from "hacksh/ui";

const ui = pretty();
try {
  await ui.logger.step("Release", async () => {
    const build = ui.task("Build", { details: { target: "web" } });
    const compile = build.task("Compile");
    compile.line("Reading source files");
    compile.update("50%");
    compile.success();
    build.success();
  });
  ui.notice({ tone: "info", title: "Ready for review" });
} finally {
  await ui.flush();
}
```

A task inherits the active logger step. Child tasks keep their parent even
when siblings run concurrently. `update` changes the current status in the
live tree only. Use `line` for messages that should also appear in the
timeline and linear output. The optional stream identifies the child
process source. Both streams appear as diagnostics on stderr. `success`, `fail`, and `skip` close
a task. Closing a parent skips unfinished children. Flushing skips remaining
open tasks. Writing to a closed task throws.

Use `await ui.suspend(work)` to lend the terminal to another program. The UI
drains queued writes before calling `work` and restores the terminal even if
it throws. Overlapping terminal owners fail immediately.

## Standalone ownership

Standalone `pretty()` uses Ink when stdin and stderr are TTYs and CI mode
is off. Redirecting stdout alone keeps the live view on stderr.

Each factory also returns a UI that a script can use directly. The script
owns cleanup. Standalone `flush()` keeps the selected view in terminal scrollback by default.
Tree mode preserves folded branches and expanded details, including rows outside
the viewport. Press `p` to select chronological output before flushing.
The Outputs panel disappears and results go to stdout once.
Pass `{ keepLogs: false }` to discard the live log. Command runners clear the
view on success and keep chronological diagnostics on failure or interruption. Linear output is already written and stays visible. Await the prompt and spinner before flushing.

```ts
import { pretty } from "hacksh/ui";
import { stat } from "node:fs/promises";

const ui = pretty();
try {
  ui.logger.info("Choosing files");
  const files = await ui.prompt.multiselect({
    message: "Which files should I inspect?",
    options: [{ value: "README.md" }, { value: "LICENSE" }],
  });
  const sizes = await ui.wait(
    () => Promise.all(files.map(async (file) => ({ file, bytes: (await stat(file)).size }))),
    { message: "Reading file sizes" },
  );
  ui.output.json(sizes);
} finally {
  await ui.flush();
}
```

The UI coordinates input, rendering, and terminal ownership. A printer renders
events within the UI. Commands and scripts use `logger` for progress and
diagnostics, `prompt` for input, `wait` for work in
progress, and `output` for results. Logs and prompts go to stderr. Results
from `output.print`, `output.println`, and `output.json` go to stdout.
Opening the Outputs panel must never duplicate a result on stdout.

## One Plain format, two ways to view it

| UI and mode                                                | Presentation                           | Scrolling and keys                               |
| ---------------------------------------------------------- | -------------------------------------- | ------------------------------------------------ |
| `plain()`                                                  | Linear output                          | The terminal owns scrollback. No view shortcuts. |
| `pretty()` in Tree mode (default on interactive terminals) | Hierarchical log groups and steps      | Ink handles scrolling and view shortcuts.        |
| `pretty()` in Plain mode                                   | The same events in chronological order | Ink still handles scrolling and view shortcuts.  |

Press `p` to switch between Tree and Plain without losing history. Each view
remembers its scroll position. In both views, `o` toggles the
Outputs panel (a preview of buffered stdout results) and `v` toggles verbose logs. With an explicit log level,
`v` has no visible effect. While a prompt owns the terminal, those keys
belong to the prompt.

Pretty's Plain mode shows a timeline of events in arrival order.
Both UIs share log formatting. The timeline also uses the plain prompt
renderer and cursor positioning. Both modes use the plain spinner and
settled wait rows. Pretty manages the screen, so wrapping, visible history,
and panel controls can differ.

When interaction is unavailable (for example, in CI or with redirected stdin
or stderr), `pretty()` falls back to `plain()` without starting Ink. There
are no view shortcuts, spinners run without animation, and prompts reject
with reason `non-interactive` instead of waiting for input.

## Custom rendering

Use `createUI({ printer })` to keep the built-in prompt handling, task tree,
queue and cleanup while customizing event rendering. Delegate unfamiliar
events to a default printer so that prompts remain visible.

```ts
import { createUI } from "hacksh/ui";
import { createPlainPrinter } from "hacksh/printer";

const fallback = createPlainPrinter();
const ui = createUI({
  printer: {
    print(event) {
      if (event.type === "notice") {
        return fallback.print({ ...event, notice: { ...event.notice, tone: "warning" } });
      }
      return fallback.print(event);
    },
  },
});
try {
  ui.notice({ title: "Disk space is low" });
} finally {
  await ui.flush();
}
```

Implementing the full `UI` interface directly is experimental during 0.x.
Its required members may change. A custom implementation owns terminal
access and cleanup. See [terminal ownership](ui-architecture.md) for details.

## Migrating earlier integrations

Use `plain()` or `pretty()` from `hacksh/ui` for built-in sessions and
`wait()` for progress callbacks. For logger-only integrations, import
`createPlainLogPrinter` or `createPrettyLogPrinter` from `hacksh/logging`.
The linear CLI event renderer is `createPlainPrinter` from `hacksh/printer`.
Import `Printer` and `PrintEvent` from that same entry point.

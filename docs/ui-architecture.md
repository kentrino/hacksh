# Terminal UI Architecture

See the [Terminal UI guide](ui.md) for the API, examples and keyboard controls.
The runner adapts command events to display operations. The UI owns terminal
access, and a printer renders events for one session. The rich renderer loads
Ink only when the session needs a live view.

## Command ownership

The factories return a `UI`. An application can also pass its own object (experimental)
implementing that interface. It needs no printer factory or Ink dependency.
The runner calls the object's display methods and calls `flush({ keepLogs })`
even if the handler throws. A custom UI owns its streams and terminal access.

For the built-in factories, each run binds the renderer to a fresh
print queue, terminal lock, and command context. The runner supplies the
command category and abort signal, drains pending writes, and releases the
live view even on failure. Reuse a UI across sequential runs. Finish any
standalone work and call `flush()` before passing it to a runner.

- With `ui: pretty()` or automatic selection (omit `ui`), the runner can start
  Ink only when all three streams are the standard process streams and TTYs
  and CI mode is off. Replacing or redirecting stdout alone disables the
  live view but leaves prompts available.
- Prompts require TTY stdin and stderr with CI mode off. A custom stdin or
  stderr must set `isTTY: true` to count as a TTY. This also applies to
  `plain({ stderr })`. Without it, prompts reject with `non-interactive`.
- `plain()` always uses linear output. Explicit runner streams take precedence
  over streams passed to `plain()`. For ASCII symbols use `plain({ symbols: "ascii" })`.
- Choose at most one of `ui`, `printer`, and `selectPrinter`. Keep using
  `selectPrinter` for decisions based on validated root arguments. It runs
  after parsing, so help, version, and parse errors skip it.
- `createUI({ printer })` accepts a custom printer. The runner reuses that
  printer, so concurrent runs can interleave writes. The `category` and `signal`
  options on all three factories apply to standalone work only.

## How the adapter uses the UI

| Command operation | UI operation                                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Display a process | Start a task with the redacted command and working directory. Append printed lines and finish with success, failure, or skip. |
| Report an error   | Send a notice with a title, structured details, and issue lines.                                                              |
| Show usage        | Render the help text first and call `raw` on the requested stream.                                                            |
| Print a version   | Call `output.println` with the version string.                                                                                |

`capabilities.rich` allows a rich layout independently of color. For stdout
help the adapter selects the rich renderer when this flag is true. Error
usage uses the linear layout on stderr. Each stream reports its own
`isTTY`, `color`, and current `columns` (possibly undefined). The UI handles
the rendered text without needing to understand command schemas.

`raw(text, { stream })` defaults to stdout. It writes through the same queue,
adds no newline, and never creates an Outputs entry. Await it to observe
write errors. Raw text alone does not start the live view. During a live
view it temporarily clears the screen, writes the text and resumes rendering.
Already buffered results still go to stdout at the end of the run.

Custom printers with exhaustive switches must handle three additional
events exported by `hacksh/printer` as `TaskPrintEvent`, `NoticePrintEvent`
and `RawPrintEvent`. Raw writes bypass the interactive timeline.

The logger sends records to file destinations independently of display
filtering. Tasks and notices are display events, so even a fatal threshold
leaves them visible and they do not appear in the log file. A custom UI
receives the filtered records through its logger. The adapter maps each timed
step to a logger group and a final success or error with a `durationMs` property.
A printer supplied to `createUI` receives the original step events instead. The lower-level
`printer` and `selectPrinter` options and the test recorder retain semantic
command events such as `usage` and `exec`.

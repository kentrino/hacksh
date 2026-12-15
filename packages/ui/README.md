# @hacksh/ui

Private Ink views for a single command run. The view reads colors from the nearest `ThemeProvider` and defaults to the Ghostty Default Style Dark palette in `@hacksh/theme`. Set `HACKSH_BACKGROUND` to a six-digit hex color to preview another terminal background.

See the [Aurora preview](../../examples/README.md#aurora-preview) for a runnable CLI.
Run `pnpm exec vp test packages/ui` for UI tests.

The printer batches `RunAction` values and passes the immutable `RunStore`
returned by `reduceRun(previous, actions)` to `RunView`. Use `undefined` for
the first snapshot. A command and its lines share an opaque identity.
The view owns disclosure and scrolling state. Prompt frames are controlled by
the caller. The runtime handles editing, validation and terminal ownership.
The printer retains the original formatted output for replay.

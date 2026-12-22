# Output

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
`printer: createPlainPrinter({ symbols: "ascii" })` to `runMain` or `runCommand`. Color follows the terminal mode. Each event is colored only when its stream
flag is on. Any non-empty `NO_COLOR` disables color, and so does a non-empty `CI`.
The symbol set does not change `output.json`. An invocation does not add automatic start or end
messages. The renderer presents only the semantic events that the command emits.

# Standard input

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

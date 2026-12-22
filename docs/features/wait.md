# Waiting for work

Use the context's `wait` to display a spinner in the left rail while a callback runs:

```ts
const data = await wait(() => fetchData(), { message: "Fetching data" });
```

`wait` is not an input prompt: it does not read input and works in non-interactive invocations.
Pass a non-empty `message` in the second argument. The callback may return a value or a
promise; `wait` infers and returns its result, and propagates its thrown error unchanged.
`wait` sends `active` and `closed` events of `type: "wait"` to the invocation's printer.
Interactive waits include animation frames. Non-interactive waits still run the callback but omit
frames, so the built-in renderer writes a static message to stderr.

Logger and output events remain visible during the wait. The built-in renderer replaces an animated
wait with the original message and a success or failure mark. Use `end: "vanish"` to clear the
animated display without leaving a line.
With `printer: createPlainPrinter({ symbols: "ascii" })`, the spinner and rail use ASCII. Only one prompt or wait may be
active per invocation. A wait started while a prompt, another wait, a stdin read, or a
terminal-owning external command holds the terminal rejects with an `Error` that names the owner;
input prompts and terminal-owning commands started during a wait fail with `overlapping`. Captured
`exec` calls remain available. An empty `message` or a non-function callback rejects with a
`TypeError`.

Wait does not read stdin or enable raw mode. An invocation abort stops the animation
and closes the display, but still awaits the callback and retains the terminal lock
until it settles. Pass the command context's `signal` to cancellable work. If the
callback rejects, its error takes precedence; otherwise an aborted wait rejects with
the signal's `reason`. Printer failures similarly close the display and rethrow the printer's
error once the callback settles.

Custom printers receive a `WaitState` in each `{ type: "wait", wait }` event. `frame` is
present for animated waits (including their closing event), and absent for static
waits. The closing state carries `end` when the caller passed it and `failed: true` when the work
threw or the wait was aborted. `wait` always uses the built-in implementation, including under
`runTestCommand`, where the invocation is non-interactive and the callback runs directly.

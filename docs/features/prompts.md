# Interactive input

Every `run` context has a `prompt` with `select`, `multiselect`, `autocomplete`, `confirm`, `text`, and `password` methods. Interactive input
is separate from `logger`: prompts share the invocation's selected printer, serialized output queue,
terminal lock, terminal mode, and abort signal.

```ts
const deploy = defineCommand({
  name: "deploy",
  async run({ logger, prompt }) {
    const environment = await prompt.select({
      message: "Environment",
      options: [
        { value: "staging", hint: "safe default" },
        { value: "production", label: "Production" },
      ] as const,
      initialValue: "staging",
    }); // "staging" | "production"
    const confirmed = await prompt.confirm({ message: `Deploy to ${environment}?` });
    if (!confirmed) return;
    const release = await prompt.text({
      message: "Release name",
      placeholder: "v1.2.3",
      validate: (value) => (value.length === 0 ? "A release name is required" : undefined),
    });
    logger.success("Deploying {release}", { release });
  },
});
```

Select values retain their literal union type. Arrow keys change the selected choice, Enter accepts
it, and `initialValue` controls the initial selection. Confirm accepts `y`, `n`, or Enter; Enter
uses `initialValue` when supplied and otherwise means no. Text displays its placeholder without
using it as input, supports editing, and repeats the prompt only when `validate` returns a nonempty
message; `""` means valid. Backspace removes one Unicode code point. Input pasted after a selection
or confirmation is retained for the next sequential prompt instead of being discarded.

Use `password` for secret input and `multiselect` for choosing multiple options:

```ts
const token = await prompt.password({ message: "API token" }); // string

const targets = await prompt.multiselect({
  message: "Packages",
  options: [{ value: "cli" }, { value: "core" }],
  initialValues: ["core"],
  min: 1,
}); // ("cli" | "core")[]
```

`password` hides all typed characters (including length) during input and on the submitted line,
emits no per-keystroke print events, and never includes the value or its length in `PromptState`,
`PrintEvent`, errors, logs, or `StubPrompter.calls`. Backspace removes one trailing grapheme
cluster (same as `text`), control characters are ignored, and Enter submits the input while
preserving empty strings and leading/trailing whitespace. Unlike other prompts, `password` does
not retain type-ahead: when it settles (on Enter, Ctrl-C/Escape, or Ctrl-D), it discards queued
keys and performs a best-effort drain while raw mode is still active (waiting for 25 ms of idle
input, capped at 250 ms total) to drop trailing bytes from a paste before restoring the terminal.
Bytes arriving after that window are delivered to later prompts. If you pass the returned secret
to `exec`, pass it in `redact` so child output and logs stay redacted.

`multiselect` shares `options`, `label`, `hint`, and `sortBy` with `select`, returns selected values
in display order, and accepts `initialValues` (default `[]`), `min` (default `0`), and `max`
(default `options.length`). Arrow keys move the cursor, Space toggles the focused choice, and Enter
submits. Unselecting is always allowed; attempting to submit below `min` or add past `max` warns and
continues. Invalid bounds or unknown/duplicate/excess `initialValues` fail before input with
`invalid-options`.

Use `autocomplete` for a searchable single choice:

```ts
const environment = await prompt.autocomplete({
  message: "Environment",
  placeholder: "Type to filter…",
  options: [
    { value: "production", label: "Production", priority: 20 },
    { value: "staging", label: "Staging", hint: "safe default", priority: 10 },
  ],
  sortBy: (item) => item.priority,
}); // "production" | "staging"; displays Staging before Production
```

Autocomplete filters labels (falling back to values) by case-insensitive substring,
preserving the configured option order rather than ranking matches. An empty query
shows all options, initially with none selected. Down enters selection at the first
match; Up/Down move without wrapping. Up at the first match or Escape returns to
editing. Typing or Backspace while selecting edits the query and returns to input.
Enter submits only a selected match; it does nothing while editing or with no matches.
Backspace removes one grapheme cluster. Escape while editing and Ctrl-C cancel.
The placeholder is display-only, reappears when the query becomes empty, and remains
until the terminal delivers committed input; OS IME composition is not observable.
The pretty printer anchors the real cursor at the input end, including wrapped input.

`select`, `multiselect`, and `autocomplete` accept `sortBy: (item) => string | number`. The
callback receives the complete inferred option item, including custom fields such
as `priority`; the prompt still returns only its `value`, preserving literal types.
Without `sortBy`, options retain their definition order. With it, keys are computed
once per option at prompt startup and sorted ascending, stably: equal keys retain
definition order, and the original array is never reordered. Autocomplete filtering
preserves this sorted order without recomputing keys. `initialValue` on select
chooses a value in the sorted list without changing that order.

Numeric keys use numeric order; strings use locale-independent UTF-16 lexical
order, not locale-aware collation or numeric-string ordering. All keys in one
prompt must have the same type. Invalid keys (including `NaN`) or mixed types
produce `HackshError` (`detail.kind === "prompt"`, `reason: "invalid-options"`); a thrown callback
produces `input-error` with the original error as `cause`.
Explicit option types take the whole item type, for example
`SelectOptions<{ value: "staging" | "production"; priority: number }>`.

Input prompts require TTY stdin and stderr and an unset or empty `CI`, regardless of the printer.
Stdout does not matter: prompts render on stderr, so `my-cli | jq .` still prompts on the terminal.
In a non-interactive invocation, an input prompt rejects with `HackshError` (`detail.kind === "prompt"`,
`reason: "non-interactive"`) without waiting for input, even if a default is available. `initialValue` only
sets the initial selection or the answer Enter accepts; it is not a fallback for non-interactive mode. Its
`detail.nonInteractiveReason` names the first cause that applies: `ci` (`CI` is set), `stdin-not-tty`, or
`stderr-not-tty`, and the message says the same, for example
`Cannot request text input because standard input is not a terminal: Name`.
The detail's `reason` and `prompt` fields identify why input failed and the prompt's
`kind`, `message`, and select/autocomplete `choices`. Reasons distinguish `non-interactive`, `cancelled`,
`aborted`, `eof`, `overlapping`, `invalid-options`, `input-error`, and `printer-error`. Ctrl-C and
Escape cancel (except Escape from autocomplete selection, which returns to editing);
`runMain` reports cancellation and exits with status 130. A prompt that starts or is
waiting after the invocation's `signal` aborts fails with `aborted` and the signal's reason as its
`cause`. Only one prompt may be active in an invocation. Input listeners and raw terminal mode are
restored after every outcome.
Failed prompts emit a non-visible `closed` prompt state through the same printer before rejecting,
so callers that catch cancellation, EOF, input, or printer errors do not leave stale terminal UI.

Active pretty prompts draw on stderr and redraw in place rather than appending a block for every
key. A completed prompt collapses to one result line. If a logger or output event arrives while a
prompt is active, the printer removes the prompt, renders the event on its own stream, and then
redraws the current prompt state. Physical rows are calculated from explicit newlines, ANSI-free
Unicode display width, and `stderr.columns`, including terminal wrapping. When a custom output writer does not expose a
positive `columns` value, the renderer conservatively counts explicit lines only.

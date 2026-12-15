import { createTheme, type Theme } from "@hacksh/theme";
import { PassThrough } from "node:stream";
import { render, renderToString, type Instance } from "ink";
import { createElement } from "react";
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  HelpView,
  type HelpSection,
  ThemeProvider,
  RunView,
  reduceRun,
  type RunAction,
  type RunStore,
} from "@hacksh/ui";
import { normalizeJson } from "./serialization.ts";
import { execGroup } from "./exec-group.ts";
import type { UsageSummary, PromptState, PromptPrintEvent, WaitPrintEvent } from "./printer.ts";
import { createPrettyPrinter } from "./pretty.ts";
import { eventStream, type Printer } from "./printer.ts";

export function renderHelp(
  usage: UsageSummary,
  sections: readonly HelpSection[],
  color: boolean,
  env: Readonly<Record<string, string | undefined>>,
) {
  const columns = process.stdout.columns || 80;
  const theme = createTheme({ background: terminalBackground(env) });
  return renderToString(
    createElement(
      ThemeProvider,
      { theme },
      createElement(HelpView, { ...usage, sections, columns, color }),
    ),
    { columns },
  );
}

export type MouseReportObserver = (chunk: Uint8Array | string) => void;

export interface InteractiveTerminal {
  readonly owner: string | undefined;
  onChange?: () => void;
  startMouseObservation(): MouseReportObserver;
}

export interface InteractivePrinter extends Printer {
  onCommandEnd(id: object, success: boolean): void;
  finish(success: boolean): Promise<void>;
}

function detailText(line: string) {
  return stripVTControlCharacters(line).replace(/^│  /u, "");
}

function promptFrame(state: PromptState, color: boolean, theme: Theme) {
  const prompt: NonNullable<RunStore["prompt"]> = {
    title: state.message,
    error: state.error,
    ...promptBody(state),
  };
  const store = reduceRun(undefined, [{ type: "prompt", prompt }]);
  return renderToString(
    createElement(ThemeProvider, { theme }, createElement(RunView, { store, color })),
    {
      columns: process.stderr.columns,
    },
  );
}

function promptBody(state: PromptState) {
  switch (state.kind) {
    case "text":
      return {
        input: state.value,
        placeholder: state.placeholder,
        editing: true,
        help: "type to edit · Enter submit · Esc cancel",
      };
    case "autocomplete":
      return {
        input: state.query,
        placeholder: state.placeholder,
        editing: state.phase === "input",
        choices: state.choices,
        help:
          state.phase === "input"
            ? "INPUT · type to filter · ↓ select · Esc cancel"
            : "SELECT · ↑/↓ move · Enter choose · Esc edit",
      };
    case "select":
      return { choices: state.choices, help: "↑/↓ move · Enter select · Esc cancel" };
    case "confirm":
      return {
        confirm: state.value,
        help: "←/→ switch · y/n choose · Enter confirm · Esc cancel",
      };
  }
}

// Ink sets a UTF-8 decoder on its input. Keep the command's stdin byte-oriented
// and detach synchronously before the next terminal owner sets its raw mode.
function interactiveInput(observe: MouseReportObserver) {
  const raw = process.stdin.isRaw;
  const flowing = process.stdin.readableFlowing;
  let active = false;
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(enabled: boolean) {
      if (active === enabled) return;
      active = enabled;
      process.stdin.setRawMode(enabled || raw);
      process.stderr.write(enabled ? "\x1b[?1000h\x1b[?1006h" : "\x1b[?1006l\x1b[?1000l");
      if (enabled) {
        process.stdin.on("data", observe);
        process.stdin.pipe(input, { end: false });
      } else {
        process.stdin.off("data", observe);
        process.stdin.unpipe(input);
        if (flowing) process.stdin.resume();
        else process.stdin.pause();
      }
    },
  });
  return input;
}

// Avoid terminal queries that would race with prompt input.
export function terminalBackground(env: Readonly<Record<string, string | undefined>>) {
  const explicit = env.HACKSH_BACKGROUND;
  if (explicit && /^#[a-f\d]{6}$/iu.test(explicit)) return explicit;
  const index = env.COLORFGBG?.split(";").at(-1);
  return index === "7" || index === "15" ? "#ffffff" : undefined;
}

export function createInteractivePrinter(
  terminal: InteractiveTerminal,
  signal: AbortSignal,
  color: boolean,
  defaultLevel: boolean,
  env: Readonly<Record<string, string | undefined>> = process.env,
): InteractivePrinter {
  const theme = createTheme({ background: terminalBackground(env) });
  const logs: string[] = [];
  let store = reduceRun(undefined, []);
  const actions: RunAction[] = [];
  const outputs: string[] = [];
  const pretty = createPrettyPrinter({
    color,
    stdout: process.stdout,
    frameContext: () => logs.slice(-3),
    renderActivePrompt: (prompt) => promptFrame(prompt, color, theme),
    stderr: process.stderr,
  });
  let formatted = "";
  const capture = {
    write(text: string) {
      formatted += text;
    },
  };
  const formatter = createPrettyPrinter({
    color,
    stdout: capture,
    stderr: capture,
  });
  let instance: Instance | undefined;
  let input: ReturnType<typeof interactiveInput> | undefined;
  let finished = false;
  let pending: NodeJS.Timeout | undefined;

  function draw() {
    pending = undefined;
    if (finished || signal.aborted || terminal.owner) return;
    store = reduceRun(store, actions);
    actions.length = 0;
    const screen = createElement(
      ThemeProvider,
      { theme },
      createElement(RunView, {
        store,
        color,
        onInterrupt: () => process.kill(process.pid, "SIGINT"),
      }),
    );
    if (instance) instance.rerender(screen);
    else {
      input = interactiveInput(terminal.startMouseObservation());
      instance = render(screen, {
        stdout: process.stderr,
        stdin: input,
        incrementalRendering: true,
        interactive: true,
        patchConsole: false,
        exitOnCtrlC: false,
        kittyKeyboard: { mode: "disabled" },
      });
    }
  }

  function suspend() {
    clearTimeout(pending);
    pending = undefined;
    instance?.clear();
    instance?.unmount();
    instance = undefined;
    input?.setRawMode(false);
    input = undefined;
  }

  let active: PromptPrintEvent | WaitPrintEvent | undefined;

  function replay(success: boolean) {
    if ((!success || signal.aborted) && logs.length) process.stderr.write(logs.join("\n") + "\n");
    for (const text of outputs) process.stdout.write(text);
  }

  function onExit(code: number) {
    suspend();
    replay(code === 0);
  }

  draw();
  process.prependOnceListener("exit", onExit);
  terminal.onChange = () => {
    suspend();
    if (!terminal.owner) pending = setTimeout(draw, 32);
  };
  signal.addEventListener("abort", suspend, { once: true });

  return {
    print(event) {
      if (event.type === "prompt") {
        active =
          event.prompt.status === "active" || event.prompt.status === "error" ? event : undefined;
        return pretty.print(event);
      }
      if (event.type === "wait") {
        active = event.wait.status === "closed" ? undefined : event;
        if (active) return pretty.print(event);
        void pretty.print({ ...event, wait: { ...event.wait, end: "vanish" } });
        if (event.wait.end !== "vanish") {
          const title = (event.wait.failed ? "× " : "✓ ") + event.wait.message;
          actions.push({ type: "message", title, completed: !event.wait.failed });
          logs.push(...title.split("\n"));
        }
        return;
      }
      formatted = "";
      void formatter.print(event);
      if (eventStream(event) === "stdout") {
        outputs.push(formatted);
        actions.push({ type: "output", text: formatted });
      } else {
        const lines = formatted.slice(0, -1).split("\n");

        const hidden =
          defaultLevel &&
          event.type === "log" &&
          (event.record.level === "debug" || event.record.level === "trace");
        if (!hidden) for (const line of lines) logs.push(line);
        const [first = "", ...rest] = lines;
        if (event.type === "log") {
          const { record } = event;
          const [headline = "", ...details] = record.message.split("\n");
          const title = record.level === "info" && record.kind === "message" ? headline : first;
          const fields = Object.keys(record.properties).length
            ? (normalizeJson(record.properties) as Record<string, unknown>)
            : undefined;
          if (!fields && !details.length && record.level === "info")
            details.push(
              [record.category.join(":"), new Date(record.timestamp).toISOString()]
                .filter(Boolean)
                .join(" · "),
            );
          actions.push(
            hidden
              ? { type: "verbose", text: title, details, fields }
              : {
                  type: "message",
                  title: record.kind === "success" ? stripVTControlCharacters(first) : title,
                  completed: record.kind === "success",
                  details,
                  fields,
                },
          );
        } else {
          if (event.type === "exec" && event.phase === "start") {
            actions.push({
              type: "command",
              id: execGroup(event) ?? event,
              name: stripVTControlCharacters(basename(event.command.file)),
              invocation: stripVTControlCharacters(first),
              details: rest.map(detailText),
            });
          } else if (event.type === "exec-output") {
            actions.push({ type: "line", id: execGroup(event), text: event.text });
          } else {
            for (const title of lines) actions.push({ type: "message", title });
          }
        }
        if (!hidden && active) return pretty.print(active);
      }
      if (instance && !pending) pending = setTimeout(draw, 32);
    },
    onCommandEnd(id, success) {
      actions.push({ type: "command-end", id, status: success ? "done" : "failed" });
      if (instance && !pending) pending = setTimeout(draw, 32);
    },
    async finish(success) {
      if (finished) return;
      finished = true;
      terminal.onChange = undefined;
      signal.removeEventListener("abort", suspend);
      const last = instance;
      suspend();
      await last?.waitUntilExit();
      process.removeListener("exit", onExit);
      replay(success);
    },
  };
}

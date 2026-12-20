import { createTheme } from "@hacksh/theme";
import { render, type Instance } from "ink";
import { createElement } from "react";
import { LogHistory, ThemeProvider, RunView, reduceRun, type RunAction } from "@hacksh/ui";
import { createInkStdin, type MouseReportObserver } from "./ink-stdin.ts";
import { promptFrame } from "./frames.ts";
import { terminalBackground } from "./terminal-background.ts";
import { appendRows, projectRunEvent } from "./run-actions.ts";
import type { Printer, PromptPrintEvent, WaitPrintEvent } from "@hacksh/plain-printer";
import { renderPlainLine, settledWaitRows, createPlainPrinter } from "@hacksh/plain-printer";

export { renderHelp } from "./frames.ts";
export { terminalBackground } from "./terminal-background.ts";
export type { MouseReportObserver } from "./ink-stdin.ts";

export interface InteractiveTerminal {
  readonly owner: string | undefined;
  onChange?: () => void;
  startMouseObservation(): MouseReportObserver;
}

export interface InteractivePrinter extends Printer {
  onCommandEnd(id: object, success: boolean): void;
  finish(success: boolean): Promise<void>;
}

/** Standalone logging owns stdin until flush and retains successful output. */
export function createStandalonePrinter(color: boolean) {
  return createInteractivePrinter(
    { owner: undefined, startMouseObservation: () => () => {} },
    new AbortController().signal,
    color,
    false,
    process.env,
    { keepLogs: true },
  );
}

export function createInteractivePrinter(
  terminal: InteractiveTerminal,
  signal: AbortSignal,
  color: boolean,
  hideVerbose: boolean,
  env: Readonly<Record<string, string | undefined>> = process.env,
  { keepLogs = false } = {},
): InteractivePrinter {
  const theme = createTheme({ background: terminalBackground(env) });
  const history = new LogHistory();
  const logs = history.lines;
  let store = reduceRun(undefined, []);
  const actions: RunAction[] = [];
  const outputs: string[] = [];
  const plain = createPlainPrinter({
    color,
    stdout: process.stdout,
    frameContext: () => logs.slice(-3).map((row) => row.text),
    renderActivePrompt: (prompt) => promptFrame(prompt, color, theme),
    stderr: process.stderr,
  });
  let instance: Instance | undefined;
  let input: ReturnType<typeof createInkStdin> | undefined;
  let finished = false;
  let pending: NodeJS.Timeout | undefined;

  function draw() {
    pending = undefined;
    if (finished || signal.aborted || terminal.owner) return;
    store = reduceRun(store, actions, history);
    actions.length = 0;
    const screen = createElement(
      ThemeProvider,
      { theme },
      createElement(RunView, {
        store,
        history,
        color,
        onInterrupt: () => process.kill(process.pid, "SIGINT"),
      }),
    );
    if (instance) instance.rerender(screen);
    else {
      input = createInkStdin(terminal.startMouseObservation());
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

  function flushCaptured(success: boolean) {
    if ((keepLogs || !success || signal.aborted) && logs.length)
      process.stderr.write(logs.map((row) => row.text).join("\n") + "\n");
    for (const text of outputs) process.stdout.write(text);
  }

  function onExit(code: number) {
    suspend();
    flushCaptured(code === 0);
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
        return plain.print(event);
      }
      if (event.type === "wait") {
        active = event.wait.status === "closed" ? undefined : event;
        if (active) return plain.print(event);
        void plain.print({ ...event, wait: { ...event.wait, end: "vanish" } });
        if (event.wait.end !== "vanish") {
          const title = (event.wait.failed ? "× " : "✓ ") + event.wait.message;
          actions.push({ type: "message", title, completed: !event.wait.failed });
          const rows = settledWaitRows(event.wait);
          appendRows(
            history,
            rows,
            rows.map((row) => renderPlainLine(row, color)),
            color,
          );
        }
        return;
      }
      const projection = projectRunEvent(event, { color, hideVerbose }, history);
      for (const action of projection.actions) actions.push(action);
      if (projection.output !== undefined) outputs.push(projection.output);

      if (projection.logs.length && active) return plain.print(active);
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
      flushCaptured(success);
    },
  };
}

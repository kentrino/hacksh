import { createTheme } from "@hacksh/theme";
import { render, type Instance } from "ink";
import { createElement } from "react";
import { LogHistory, ThemeProvider, RunView, reduceRun, type RunAction } from "@hacksh/ui";
import { createInkStdin, type MouseReportObserver } from "./ink-stdin.ts";
import { promptFrame, renderTree } from "./frames.ts";
import { terminalBackground } from "./terminal-background.ts";
import { appendRows, projectRunEvent } from "./run-actions.ts";
import type { Printer, PromptPrintEvent, WaitPrintEvent } from "@hacksh/plain-printer";
import {
  isTerminalExecEvent,
  renderPlainLine,
  settledWaitRows,
  createPlainPrinter,
} from "@hacksh/plain-printer";

export { renderHelp } from "./frames.ts";
export { terminalBackground } from "./terminal-background.ts";
export type { MouseReportObserver } from "./ink-stdin.ts";

export interface InteractiveTerminal {
  readonly owner: string | undefined;
  onChange?: () => void;
  startMouseObservation(): MouseReportObserver;
}

export interface InteractivePrinter extends Printer {
  finish(success: boolean, retainLogs?: boolean): Promise<void>;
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
    frameContext: () => history.promptContext,
    // The view can change between prompts. Use the plain renderer (including
    // its cursor calculations) while the chronological view is selected.
    get renderActivePrompt() {
      return history.timeline
        ? undefined
        : (prompt: PromptPrintEvent["prompt"]) => promptFrame(prompt, color, theme);
    },
    stderr: process.stderr,
  });
  let instance: Instance | undefined;
  let input: ReturnType<typeof createInkStdin> | undefined;
  let finished = false;
  let pending: NodeJS.Timeout | undefined;

  function applyPending() {
    if (!actions.length) return;
    store = reduceRun(store, actions, history);
    actions.length = 0;
  }

  function draw() {
    pending = undefined;
    if (finished || signal.aborted || terminal.owner) return;
    applyPending();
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

  function flushCaptured(success: boolean, retainLogs = keepLogs) {
    const failed = !success || signal.aborted;
    if (retainLogs && !failed && !history.timeline) {
      // The last step may have finished between the last paint and flush().
      applyPending();
      const tree = renderTree(store, history, color, theme);
      if (tree) process.stderr.write(tree);
    } else if (retainLogs || failed) {
      const rows = history.verbose ? history.allLines : logs;
      if (rows.length) process.stderr.write(rows.map((row) => row.text).join("\n") + "\n");
    }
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
      // Ink is unmounted while the child reads the terminal. Print its lines
      // once, leaving concurrent background commands in the live view.
      if (event.type === "exec-output" && terminal.owner === "exec" && isTerminalExecEvent(event)) {
        return plain.print(event);
      }
      if (event.type === "raw") {
        suspend();
        try {
          return plain.print(event);
        } finally {
          if (!terminal.owner) pending = setTimeout(draw, 32);
        }
      }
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
          const lines = rows.map((row) => renderPlainLine(row, color));
          appendRows(history, rows, lines, color);
        }
        return;
      }
      const projection = projectRunEvent(event, { color, hideVerbose }, history);
      for (const action of projection.actions) actions.push(action);
      if (projection.output !== undefined) outputs.push(projection.output);

      if (projection.logs.length && active) return plain.print(active);
      if (instance && !pending) pending = setTimeout(draw, 32);
    },
    async finish(success, retainLogs) {
      if (finished) return;
      finished = true;
      terminal.onChange = undefined;
      signal.removeEventListener("abort", suspend);
      const last = instance;
      suspend();
      await last?.waitUntilExit();
      process.removeListener("exit", onExit);
      flushCaptured(success, retainLogs);
    },
  };
}

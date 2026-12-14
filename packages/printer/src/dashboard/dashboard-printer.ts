import { PassThrough } from "node:stream";
import { render, useInput, type Instance } from "ink";
import { createElement } from "react";
import { Dashboard, type DashboardProps } from "./dashboard.ts";
import { createPrettyPrinter } from "../pretty.ts";
import { eventStream, type Printer } from "../printer.ts";

export type MouseReportObserver = (chunk: Uint8Array | string) => void;

export interface DashboardTerminal {
  readonly owner: string | undefined;
  onChange?: () => void;
  startMouseObservation(): MouseReportObserver;
}

export interface DashboardPrinter extends Printer {
  finish(success: boolean): Promise<void>;
}

function Screen(props: DashboardProps) {
  useInput((input, key) => {
    if (key.ctrl && input === "c") process.kill(process.pid, "SIGINT");
  });
  return createElement(Dashboard, props);
}

// Ink sets a UTF-8 decoder on its input. Keep the command's stdin byte-oriented
// and detach synchronously before the next terminal owner sets its raw mode.
function dashboardInput(observe: MouseReportObserver) {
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

export function createDashboardPrinter(
  terminal: DashboardTerminal,
  signal: AbortSignal,
  color: boolean,
  defaultLevel: boolean,
  summarizeError?: (error: Error) => unknown,
): DashboardPrinter {
  const logs: string[] = [];
  const verbose: string[] = [];
  const commands = new Set<number>();
  const outputs: string[] = [];
  const pretty = createPrettyPrinter({
    color,
    stdout: process.stdout,
    stderr: process.stderr,
    summarizeError,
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
    summarizeError,
  });
  let instance: Instance | undefined;
  let input: ReturnType<typeof dashboardInput> | undefined;
  let finished = false;
  let pending: NodeJS.Timeout | undefined;

  function draw() {
    pending = undefined;
    if (finished || signal.aborted || terminal.owner) return;
    const screen = createElement(Screen, {
      logs: logs.slice(),
      verbose: verbose.slice(),
      outputs: outputs.slice(),
      commands: new Set(commands),
      color,
    });
    if (instance) instance.rerender(screen);
    else {
      input = dashboardInput(terminal.startMouseObservation());
      instance = render(screen, {
        stdout: process.stderr,
        stdin: input,
        alternateScreen: true,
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
    instance?.unmount();
    instance = undefined;
    input?.setRawMode(false);
    input = undefined;
  }

  let promptScreen = false;
  function leavePrompt() {
    if (promptScreen) process.stderr.write("\x1b[?1049l");
    promptScreen = false;
  }

  function restore() {
    suspend();
    leavePrompt();
  }

  function replay(success: boolean) {
    if ((!success || signal.aborted) && logs.length) process.stderr.write(logs.join("\n") + "\n");
    for (const text of outputs) process.stdout.write(text);
  }

  function onExit(code: number) {
    restore();
    replay(code === 0);
  }

  draw();
  process.prependOnceListener("exit", onExit);
  terminal.onChange = () => {
    restore();
    if (terminal.owner === "prompt") {
      // Keep context visible for a decision, even before the first scheduled redraw.
      promptScreen = true;
      process.stderr.write("\x1b[?1049h\x1b[H");
      if (logs.length) process.stderr.write(logs.slice(-process.stderr.rows).join("\n") + "\n");
    } else if (!terminal.owner) pending = setTimeout(draw, 32);
  };
  signal.addEventListener("abort", suspend, { once: true });

  return {
    print(event) {
      if (event.type === "prompt" && promptScreen && event.prompt.status === "submitted") {
        // Erase the active frame on its own screen before committing the answer.
        void pretty.print({ ...event, prompt: { ...event.prompt, status: "closed" } });
        leavePrompt();
      }
      if (event.type === "prompt" || event.type === "wait") return pretty.print(event);
      formatted = "";
      void formatter.print(event);
      if (eventStream(event) === "stdout") outputs.push(formatted);
      else {
        const lines = formatted.slice(0, -1).split("\n");

        const hidden =
          defaultLevel &&
          event.type === "log" &&
          (event.record.level === "debug" || event.record.level === "trace");
        const target = hidden ? verbose : logs;
        for (const line of lines) {
          if (event.type === "exec-output") commands.add(logs.length);
          target.push(line);
        }
        if (!hidden && promptScreen) return pretty.print(event);
      }
      if (instance && !pending) pending = setTimeout(draw, 32);
    },
    async finish(success) {
      if (finished) return;
      finished = true;
      terminal.onChange = undefined;
      signal.removeEventListener("abort", suspend);
      const last = instance;
      restore();
      await last?.waitUntilExit();
      process.removeListener("exit", onExit);
      replay(success);
    },
  };
}

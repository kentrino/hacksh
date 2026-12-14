import { PassThrough } from "node:stream";
import { render, useInput, type Instance } from "ink";
import { createElement } from "react";
import { Dashboard, type DashboardProps } from "./dashboard.ts";
import { createPrettyPrinter } from "./pretty.ts";
import { eventStream, type Printer } from "./printer.ts";
import type { TerminalLock } from "./terminal.ts";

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
function dashboardInput() {
  const raw = process.stdin.isRaw;
  const flowing = process.stdin.readableFlowing;
  let active = false;
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode(enabled: boolean) {
      if (active === enabled) return;
      active = enabled;
      process.stdin.setRawMode(enabled || raw);
      if (enabled) process.stdin.pipe(input, { end: false });
      else {
        process.stdin.unpipe(input);
        if (flowing) process.stdin.resume();
        else process.stdin.pause();
      }
    },
  });
  return input;
}

export function createDashboardPrinter(
  terminal: TerminalLock,
  signal: AbortSignal,
  color: boolean,
  defaultLevel: boolean,
): DashboardPrinter {
  const logs: string[] = [];
  const verbose: string[] = [];
  const commands = new Set<number>();
  const outputs: string[] = [];
  const pretty = createPrettyPrinter({ color, stdout: process.stdout, stderr: process.stderr });
  let formatted = "";
  const capture = {
    write(text: string) {
      formatted += text;
    },
  };
  const formatter = createPrettyPrinter({ color, stdout: capture, stderr: capture });
  let instance: Instance | undefined;
  let input: ReturnType<typeof dashboardInput> | undefined;
  let finished = false;
  let pending: NodeJS.Immediate | undefined;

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
      input = dashboardInput();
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
    clearImmediate(pending);
    pending = undefined;
    instance?.unmount();
    instance = undefined;
    input?.setRawMode(false);
    input = undefined;
  }

  draw();
  terminal.onChange = () => {
    if (terminal.owner) suspend();
    else pending = setImmediate(draw);
  };
  signal.addEventListener("abort", suspend, { once: true });

  return {
    print(event) {
      if (event.type === "prompt" || event.type === "wait") return pretty.print(event);
      formatted = "";
      void formatter.print(event);
      if (eventStream(event) === "stdout") outputs.push(formatted);
      else {
        const lines = formatted.slice(0, -1).split("\n");
        if (event.type === "exec-output") commands.add(logs.length);
        const hidden =
          defaultLevel &&
          event.type === "log" &&
          (event.record.level === "debug" || event.record.level === "trace");
        const target = hidden ? verbose : logs;
        for (const line of lines) target.push(line);
      }
      if (instance && !pending) pending = setImmediate(draw);
    },
    async finish(success) {
      if (finished) return;
      finished = true;
      terminal.onChange = undefined;
      signal.removeEventListener("abort", suspend);
      const last = instance;
      suspend();
      await last?.waitUntilExit();
      if ((!success || signal.aborted) && logs.length) process.stderr.write(logs.join("\n") + "\n");
      for (const text of outputs) process.stdout.write(text);
    },
  };
}

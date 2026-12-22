import type { Logger } from "@hacksh/logging";
import type { PrintQueue, TerminalInput, TerminalMode } from "@hacksh/plain-printer";
import type { InteractiveTerminal } from "@hacksh/pretty-printer";
import { createWait, MouseReports, PromptController, type TerminalLock } from "@hacksh/runtime";
import { createOutput } from "./command-output.ts";
import { createDisplay, type Capabilities } from "./ui-operations.ts";
import type { UI } from "./ui.ts";

interface Session {
  queue: PrintQueue;
  logger: () => Logger;
  terminal: TerminalLock;
  input: TerminalInput;
  mode: TerminalMode;
  signal: AbortSignal;
  capabilities: Capabilities;
  flush: UI["flush"];
}

/** The same terminal and checked queue serve tasks, raw output, prompts and spinners. */
export function createSurface(session: Session) {
  const { queue, logger, terminal, input, mode, signal, capabilities } = session;
  const { display, settle } = createDisplay(queue, logger, terminal, capabilities);
  const context = {
    interactive: mode.interactive,
    terminal,
    signal,
    print: queue.printChecked.bind(queue),
  };
  const wait = createWait(context);
  const ui: UI = {
    ...display,
    get logger() {
      return logger();
    },
    wait,
    output: createOutput(queue.printer),
    prompt: new PromptController({ ...mode, ...context, input }),
    async flush(options) {
      settle();
      await session.flush(options);
    },
  };
  return { ui, settle };
}

function interactiveTerminal(terminal: TerminalLock): InteractiveTerminal {
  return {
    get owner() {
      return terminal.owner;
    },
    get onChange() {
      return terminal.onChange;
    },
    set onChange(listener) {
      terminal.onChange = listener;
    },
    startMouseObservation() {
      const mouse = new MouseReports();
      terminal.mouseReports = mouse;
      return mouse.observe;
    },
  };
}

export async function openLive(
  terminal: TerminalLock,
  signal: AbortSignal,
  color: boolean,
  hideVerbose: boolean,
  env: Readonly<Record<string, string | undefined>>,
  keepLogs = false,
) {
  const { createInteractivePrinter } = await import("@hacksh/pretty-printer");
  signal.throwIfAborted();
  return createInteractivePrinter(interactiveTerminal(terminal), signal, color, hideVerbose, env, {
    keepLogs,
  });
}

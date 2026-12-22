import type { Logger } from "@hacksh/logging";
import type {
  Notice,
  PrintQueue,
  PrintStream,
  StreamColors,
  TerminalOutput,
} from "@hacksh/plain-printer";
import { terminalInUseMessage, type TerminalLock } from "@hacksh/runtime";
import { taskTree, type Task, type TaskOptions } from "./ui-task.ts";

/** Rendering properties of one destination. Width follows terminal resizes. */
export interface StreamCapabilities {
  readonly isTTY: boolean;
  readonly color: boolean;
  readonly columns: number | undefined;
}

/** Input and layout are independent of color and of each other. */
export interface Capabilities {
  /** Whether prompts can read from the terminal. */
  readonly interactive: boolean;
  /** Whether the session supports rich layouts such as the live tree. */
  readonly rich: boolean;
  readonly stdout: StreamCapabilities;
  readonly stderr: StreamCapabilities;
}

/** Display operations shared by commands and standalone sessions. */
export interface Display {
  readonly capabilities: Capabilities;
  /** Open a branch under the current logger step. */
  task(title: string, options?: TaskOptions): Task;
  /** Show a diagnostic independently of log filtering. */
  notice(options: Notice): void;
  /** Write exact text without adding a newline. Defaults to stdout. */
  raw(text: string, options?: { stream?: PrintStream }): Promise<void>;
  /** Drain pending writes and lend the terminal to work until it settles. */
  suspend<T>(work: () => T | Promise<T>): Promise<T>;
}

export function capabilities(
  interactive: boolean,
  rich: boolean,
  colors: StreamColors | boolean,
  stdout: TerminalOutput,
  stderr: TerminalOutput,
): Capabilities {
  function describe(stream: TerminalOutput, name: PrintStream) {
    return {
      isTTY: stream.isTTY === true,
      color: typeof colors === "boolean" ? colors : colors[name],
      get columns() {
        return stream.columns;
      },
    };
  }
  return {
    interactive,
    rich,
    stdout: describe(stdout, "stdout"),
    stderr: describe(stderr, "stderr"),
  };
}

export function createDisplay(
  queue: PrintQueue,
  logger: () => Logger,
  terminal: TerminalLock,
  caps: Capabilities,
) {
  const tree = taskTree(queue.printer, logger);
  const display: Display = {
    capabilities: caps,
    task: tree.task,
    notice(notice) {
      void queue.printer.print({ type: "notice", notice });
    },
    raw(text, { stream = "stdout" } = {}) {
      return queue.printChecked({ type: "raw", text, stream });
    },
    async suspend(work) {
      if (!terminal.acquire("exec")) throw new Error(terminalInUseMessage(terminal.owner));
      try {
        await queue.drain();
        return await work();
      } finally {
        terminal.release();
      }
    },
  };
  return { display, settle: () => tree.settle() };
}

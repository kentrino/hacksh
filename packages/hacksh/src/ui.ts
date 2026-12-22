import {
  createPlainPrinter,
  createPrintQueue,
  resolveTerminalMode,
  type PlainPrinterOptions,
  type Printer,
} from "@hacksh/plain-printer";
import type { InteractivePrinter } from "@hacksh/pretty-printer";
import { TerminalLock, type Prompter, type Wait } from "@hacksh/runtime";
import { createCommandLogger, type Logger } from "@hacksh/logging";
import type { Output } from "./command-output.ts";
import { createSurface, openLive } from "./ui-context.ts";

import { registerUI, type Rendering } from "./ui-binding.ts";
import { capabilities, type Display } from "./ui-operations.ts";

export type { Capabilities, Display, StreamCapabilities } from "./ui-operations.ts";
export type { Task, TaskOptions } from "./ui-task.ts";
export type { Notice } from "@hacksh/plain-printer";
export type { Logger, Output, Prompter, Wait };
export type {
  AutocompleteOptions,
  ConfirmOptions,
  MultiselectOptions,
  PasswordOptions,
  SelectOption,
  SelectOptions,
  TextOptions,
  WaitOptions,
} from "@hacksh/runtime";

/** Settings for standalone work. Command runs supply their own category and signal. */
export interface UIOptions {
  /** Initial logger category path. */
  category?: readonly string[];
  /** Cancels terminal interaction. */
  signal?: AbortSignal;
}

/** Linear rendering, with independent output streams, color and symbols. */
export type PlainUIOptions = UIOptions & PlainPrinterOptions;

/** A complete terminal session. Implementing this interface directly is experimental. */
export interface UI extends Display {
  /** Structured diagnostics and timed steps. */
  readonly logger: Logger;
  /** Command results written to stdout. */
  readonly output: Output;
  /** Interactive input. Await one prompt at a time. */
  readonly prompt: Prompter;
  /** Show progress while a callback runs and return its result. */
  readonly wait: Wait;
  /** Skip open tasks, drain writes and release the live view. Standalone sessions keep logs by default. */
  flush(options?: { keepLogs?: boolean }): Promise<void>;
}

/** Render linear diagnostics without starting Ink. Prompts still work on a TTY. */
export function plain({ category, signal, ...options }: PlainUIOptions = {}): UI {
  return standalone({ category, signal }, { kind: "plain", options });
}

/** Use the live tree on interactive terminals and linear rendering elsewhere. */
export function pretty(options: UIOptions = {}): UI {
  return standalone(options, { kind: "live" });
}

/** Build a full UI around a custom event printer from hacksh/printer. */
export function createUI(options: UIOptions & { printer: Printer }): UI {
  if (typeof options?.printer?.print !== "function") {
    throw new TypeError(
      "createUI requires a printer with print(event). Use plain() or pretty() for built-in rendering.",
    );
  }
  return standalone(options, { kind: "custom", printer: options.printer });
}

function standalone(options: UIOptions, rendering: Rendering): UI {
  const streams = rendering.kind === "plain" ? rendering.options : {};
  const mode = resolveTerminalMode({
    stdoutIsTTY: (streams.stdout ?? process.stdout).isTTY === true,
    stderrIsTTY: (streams.stderr ?? process.stderr).isTTY === true,
  });
  const terminal = new TerminalLock();
  const signal = options.signal ?? new AbortController().signal;
  let live: Promise<InteractivePrinter> | undefined;
  const fallback = createPlainPrinter(streams);
  const livePrinter: Printer = {
    async print(event) {
      if (!live && event.type === "raw") return fallback.print(event);
      live ??= openLive(terminal, signal, mode.color.stderr, false, process.env, true);
      await (await live).print(event);
    },
  };
  const rich = rendering.kind === "live" && mode.interactive;
  const target = rendering.kind === "custom" ? rendering.printer : rich ? livePrinter : fallback;
  let queue = createPrintQueue(target);
  // Command queues retain failures for the entire invocation. A standalone UI
  // starts a fresh batch after reporting a failed drain.
  const printer: Printer = { print: (event) => queue.printer.print(event) };
  const logger = createCommandLogger(printer, options.category ?? []);
  const { ui } = createSurface({
    queue: {
      printer,
      printChecked: (event) => queue.printChecked(event),
      drain: () => queue.drain(),
    },
    logger: () => logger,
    terminal,
    signal,
    input: process.stdin,
    mode,
    capabilities: capabilities(
      mode.interactive,
      rich,
      streams.color ?? mode.color,
      streams.stdout ?? process.stdout,
      streams.stderr ?? process.stderr,
    ),
    async flush({ keepLogs = true } = {}) {
      try {
        await queue.drain();
      } catch (error) {
        queue = createPrintQueue(target);
        throw error;
      } finally {
        const current = live;
        live = undefined;
        await (await current)?.finish(true, keepLogs);
      }
    },
  });
  return registerUI(ui, rendering);
}

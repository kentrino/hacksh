import type { HackshErrorSummary } from "./errors.ts";
import type { ExecCommand } from "./exec.ts";
import type { LogRecord } from "./logger.ts";
import type { UsageSummary } from "./usage.ts";

export type PrintStream = "stdout" | "stderr";

export interface StreamColors {
  stdout: boolean;
  stderr: boolean;
}

/** Why prompts cannot run: the first of `CI` set, stdin not a TTY, stderr not a TTY. */
export type NonInteractiveReason = "ci" | "stdin-not-tty" | "stderr-not-tty";

export interface TerminalMode {
  readonly interactive: boolean;
  /** Present only when `interactive` is false. */
  readonly nonInteractiveReason?: NonInteractiveReason;
  readonly color: StreamColors;
}

export interface ResolveTerminalModeOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly stdinIsTTY?: boolean;
  readonly stdoutIsTTY?: boolean;
  readonly stderrIsTTY?: boolean;
}

function readEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  try {
    return env[key];
  } catch {
    return undefined;
  }
}

function isTruthyEnv(value: string | undefined): boolean {
  return value !== undefined && value !== "";
}

/**
 * Resolve terminal interactivity and color before command routing or argument parsing.
 * Prompts render on stderr and read stdin, so interactivity ignores stdout.
 */
export function resolveTerminalMode(options: ResolveTerminalModeOptions = {}): TerminalMode {
  const env = options.env ?? process.env;
  const ci = isTruthyEnv(readEnvironment(env, "CI"));
  const noColor = isTruthyEnv(readEnvironment(env, "NO_COLOR"));
  const stdinIsTTY = options.stdinIsTTY ?? process.stdin.isTTY === true;
  const stdoutIsTTY = options.stdoutIsTTY ?? process.stdout.isTTY === true;
  const stderrIsTTY = options.stderrIsTTY ?? process.stderr.isTTY === true;
  const colorable = !ci && !noColor;
  const color = { stdout: colorable && stdoutIsTTY, stderr: colorable && stderrIsTTY };
  const nonInteractiveReason: NonInteractiveReason | undefined = ci
    ? "ci"
    : !stdinIsTTY
      ? "stdin-not-tty"
      : !stderrIsTTY
        ? "stderr-not-tty"
        : undefined;
  return nonInteractiveReason === undefined
    ? { interactive: true, color }
    : { interactive: false, nonInteractiveReason, color };
}

export interface UsagePrintEvent {
  type: "usage";
  usage: UsageSummary;
  text: string;
  stream: PrintStream;
}

export interface VersionPrintEvent {
  type: "version";
  version: string;
}

export interface ErrorPrintEvent {
  type: "error";
  error: HackshErrorSummary;
}

export interface LogPrintEvent {
  type: "log";
  record: LogRecord;
}

export interface PromptChoiceState {
  value: string;
  label: string;
  hint?: string;
  selected: boolean;
}

export type PromptStatus = "active" | "error" | "submitted" | "closed";

interface PromptStateBase {
  message: string;
  status: PromptStatus;
  error?: string;
}

export interface SelectPromptState extends PromptStateBase {
  kind: "select";
  choices: readonly PromptChoiceState[];
  value: string;
}

export interface ConfirmPromptState extends PromptStateBase {
  kind: "confirm";
  value: boolean;
  defaultValue?: boolean;
}

export interface TextPromptState extends PromptStateBase {
  kind: "text";
  value: string;
  placeholder?: string;
}

export interface AutocompletePromptState extends PromptStateBase {
  kind: "autocomplete";
  query: string;
  placeholder?: string;
  phase: "input" | "select";
  choices: readonly PromptChoiceState[];
  value?: string;
}

export type PromptState =
  | SelectPromptState
  | ConfirmPromptState
  | TextPromptState
  | AutocompletePromptState;

export interface PromptPrintEvent {
  type: "prompt";
  prompt: PromptState;
}

export type WaitEnd = "done" | "vanish";

/** Waiting for callback completion. */
export interface WaitState {
  message: string;
  status: PromptStatus;
  error?: string;
  /** Present only for animated output. */
  frame?: number;
  /** What the caller asked for at the end: a settled line ("done", default) or none ("vanish"). */
  end?: WaitEnd;
  /** Only on the closed state: true when the work threw or the wait was aborted. */
  failed?: true;
}

export interface WaitPrintEvent {
  type: "wait";
  wait: WaitState;
}

/** Command output: exact text written to stdout, or a JSON value. */
export type OutputPrintEvent =
  | { type: "output"; kind: "text"; text: string }
  | { type: "output"; kind: "json"; data: unknown };

export interface ExecPrintEvent {
  type: "exec";
  phase: "start" | "skip";
  command: Omit<ExecCommand, "cwd"> & { cwd?: string };
  stdio: {
    stdin: "ignore" | "input" | "inherit";
    stdout: "pipe" | "inherit" | "print";
    stderr: "pipe" | "inherit" | "print";
  };
  interactive: boolean;
}

/** One line of a child's output, emitted by `exec` for a stream set to `"print"`. */
export interface ExecOutputPrintEvent {
  type: "exec-output";
  /** Which stream of the child the line came from. */
  stream: "stdout" | "stderr";
  /** One line without its line terminator, redacted and stripped of control characters. */
  text: string;
}

/** A semantic, command- and schema-free output value emitted by hacksh. */
export type PrintEvent =
  | UsagePrintEvent
  | VersionPrintEvent
  | ErrorPrintEvent
  | LogPrintEvent
  | PromptPrintEvent
  | WaitPrintEvent
  | OutputPrintEvent
  | ExecPrintEvent
  | ExecOutputPrintEvent;

/** Receives every output event produced by one command invocation. */
export interface Printer {
  print(event: PrintEvent): void | Promise<void>;
}

/**
 * Returns the stream the built-in printer uses for an event.
 * Usage events use their declared stream. Command output and version use `stdout`.
 * Everything else, including prompts, waits, errors, logs, exec events, and child output,
 * uses `stderr`, even when child output came from the child's `stdout`.
 */
export function eventStream(event: PrintEvent): PrintStream {
  if (
    event.type === "prompt" ||
    event.type === "wait" ||
    event.type === "error" ||
    event.type === "exec" ||
    event.type === "exec-output" ||
    event.type === "log"
  )
    return "stderr";
  if (event.type === "usage") return event.stream;
  return "stdout";
}

export interface OutputWriter {
  write(text: string): unknown;
}

export interface TerminalInput {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  readonly readableFlowing?: boolean | null;
  readonly readableEnded?: boolean;
  readonly destroyed?: boolean;
  setRawMode?(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: string, listener: (...args: never[]) => void): unknown;
  removeListener(event: string, listener: (...args: never[]) => void): unknown;
}

export interface TerminalOutput extends OutputWriter {
  readonly isTTY?: boolean;
  readonly columns?: number;
}

export interface PrintQueue {
  printer: Printer;
  printChecked(event: PrintEvent): Promise<void>;
  drain(): Promise<void>;
}

/** Serialize printer calls and retain failures until the invocation drains its output. */
export function createPrintQueue(target: Printer): PrintQueue {
  let pending: Promise<void> | undefined;
  let failure: unknown;
  let failed = false;

  function recordFailure(error: unknown): void {
    if (!failed) failure = error;
    failed = true;
  }

  function track(execution: Promise<void>, retainFailure: boolean): Promise<void> {
    const barrier = execution.catch((error: unknown) => {
      if (retainFailure) recordFailure(error);
    });
    pending = barrier;
    void barrier.then(() => {
      if (pending === barrier) pending = undefined;
    });
    return retainFailure ? barrier : execution;
  }

  function enqueue(event: PrintEvent, retainFailure: boolean): void | Promise<void> {
    if (pending)
      return track(
        pending.then(() => target.print(event)),
        retainFailure,
      );
    try {
      const result = target.print(event);
      if (result) return track(Promise.resolve(result), retainFailure);
    } catch (error) {
      if (retainFailure) recordFailure(error);
      else return Promise.reject(error);
    }
  }

  const printer: Printer = {
    print(event) {
      return enqueue(event, true);
    },
  };

  return {
    printer,
    async printChecked(event) {
      await enqueue(event, false);
    },
    async drain() {
      await pending;
      if (failed) throw failure;
    },
  };
}

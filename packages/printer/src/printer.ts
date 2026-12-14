export type PrintStream = "stdout" | "stderr";

export interface ExecCommand {
  file: string;
  args: readonly string[];
  cwd: string | undefined;
}

export type ExecFailureReason =
  | "exit-code"
  | "signal"
  | "spawn"
  | "timeout"
  | "aborted"
  | "output-limit"
  | "non-interactive"
  | "overlapping";

export type LogLevel = "trace" | "debug" | "info" | "warning" | "error" | "fatal";

export type LogKind = "message" | "step" | "success";

export type LogProperties = Record<string, unknown>;

/** A structured message emitted by a command's logger. */
export interface LogRecord {
  level: LogLevel;
  kind: LogKind;
  category: readonly string[];
  message: string;
  rawMessage: string;
  properties: LogProperties;
  timestamp: number;
}

export type UsageValueType = "string" | "number" | "boolean" | "json";

export interface UsageArgumentSummary {
  name: string;
  required: boolean;
  variadic: boolean;
  /** CLI input hint after unwrapping optional, default, prefault, nullable, readonly, and pipe input. */
  valueType?: UsageValueType;
  /** True when the schema adds a check, refinement, or transform that the other fields do not express. */
  opaque: boolean;
  description?: string;
  choices?: readonly string[];
  defaultValue?: unknown;
  secret: boolean;
}

export interface UsageOptionSummary {
  name: string;
  flags: readonly string[];
  takesValue: boolean;
  /** Whether the long flag also accepts a `--no-` prefixed form. */
  negatable: boolean;
  valueName?: string;
  /** CLI input hint after unwrapping optional, default, prefault, nullable, readonly, and pipe input. */
  valueType?: UsageValueType;
  /** True when the schema adds a check, refinement, or transform that the other fields do not express. */
  opaque: boolean;
  required: boolean;
  /** True when each occurrence adds a scalar array element. Omission leaves the key absent. */
  repeatable: boolean;
  description?: string;
  choices?: readonly string[];
  defaultValue?: unknown;
  env?: string;
  secret: boolean;
}

/** A flag the parser handles itself instead of passing it to the command. */
export interface UsageBuiltinFlagSummary {
  name: "help" | "version";
  /** Flags the parser accepts, short form first. `-h` / `-v` are omitted when a user option claims that alias. */
  flags: readonly string[];
  description: string;
}

export interface UsageCommandSummary {
  name: string;
  description?: string;
}

/** A schema-free description of the useful help metadata for a command. */
export interface UsageSummary {
  name: string;
  heading?: string;
  version?: string;
  description?: string;
  synopsis: string;
  arguments: readonly UsageArgumentSummary[];
  options: readonly UsageOptionSummary[];
  /**
   * Named options of the root command.
   * Empty when `commandPath` is omitted or empty.
   * `describeCommandTree` does not copy this field.
   */
  rootOptions: readonly UsageOptionSummary[];
  commands: readonly UsageCommandSummary[];
  /** Built-in flags the parser accepts for this command, such as `--help`. */
  builtins: readonly UsageBuiltinFlagSummary[];
}

export type ConfigScope = "project" | "user";

/** Config file and key that supplied an option value. */
export interface ConfigValueOrigin {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly keyPath: readonly string[];
}

export type UsageErrorReason =
  | "unknown-command"
  | "missing-command"
  | "invalid-arguments"
  | "invalid-environment";

/**
 * Where a usage failure happened.
 * hacksh sets these fields. They do not include the command object.
 */
export interface UsageErrorRoute {
  commandPath: readonly string[];
  /** Unknown command token. Set for `unknown-command` only. */
  token?: string;
  /** Visible subcommand keys. Hidden commands are omitted. */
  candidates?: readonly string[];
}

export type ValidationIssueReason =
  | "missing-value"
  | "unexpected-value"
  | "invalid-boolean"
  | "unexpected-argument"
  | "missing-argument"
  | "invalid-value"
  | "invalid-json"
  | "duplicate-option";

/** One validation failure, without schema-library-specific details. */
export interface ValidationIssueSummary {
  /** Human-readable label. Use the structured fields to identify the target and origin. */
  readonly arg: string;
  readonly message: string;
  readonly reason: ValidationIssueReason;
  /** Kebab-case option name. Matches `options[].name` from `summarizeUsage`. */
  readonly option?: string;
  /** 1-based position of the argument slot in `summarizeUsage().arguments`. */
  readonly positional?: number;
  /** Environment variable that supplied the value. */
  readonly env?: string;
  /** Config file and key that supplied the value. */
  readonly config?: ConfigValueOrigin;
  /** 1-based index of the invalid element in a repeated option. */
  readonly index?: number;
}

export type ConfigErrorReason = "read" | "parse" | "invalid-shape";

export type PromptKind = "select" | "autocomplete" | "confirm" | "text";

export type PromptErrorReason =
  | "non-interactive"
  | "cancelled"
  | "aborted"
  | "eof"
  | "overlapping"
  | "invalid-options"
  | "input-error"
  | "printer-error";

export interface PromptErrorDetails {
  kind: PromptKind;
  message: string;
  choices?: readonly string[];
}

export type StdinErrorReason =
  | "tty"
  | "empty"
  | "invalid-json"
  | "invalid-value"
  | "consumed"
  | "overlapping"
  | "aborted"
  | "input-error";

export interface StdinIssueSummary {
  readonly message: string;
  readonly path?: readonly (string | number)[];
  readonly code?: string;
}

export type HackshErrorKind =
  | "error"
  | "config"
  | "exec"
  | "exit"
  | "prompt"
  | "stdin"
  | "usage"
  | "validation"
  | "thrown"
  | "unexpected";

interface ErrorSummaryBase {
  name: string;
  message: string;
  stack?: string;
  cause?: unknown;
  properties?: Readonly<Record<string, unknown>>;
}

/**
 * Schema-free description of a thrown value. Narrow on `kind` to read the fields of each error class.
 * The same property names on any other error, including a `cause`, stay in `properties`.
 */
export type HackshErrorSummary<TValidationIssue = ValidationIssueSummary> =
  | (ErrorSummaryBase & { readonly kind: "error" })
  | (ErrorSummaryBase & {
      readonly kind: "usage";
      reason?: UsageErrorReason | (string & {});
      readonly route?: UsageErrorRoute;
    })
  | (ErrorSummaryBase & {
      readonly kind: "validation";
      reason: "invalid-arguments";
      readonly route?: UsageErrorRoute;
      readonly issues: readonly TValidationIssue[];
    })
  | (ErrorSummaryBase & {
      readonly kind: "config";
      reason: ConfigErrorReason;
      /** Config file path. */
      file: string;
      /** 1-based line, when the failure names a line. */
      line?: number;
      /** 1-based column, when the failure names a column. */
      column?: number;
    })
  | (ErrorSummaryBase & {
      readonly kind: "prompt";
      reason: PromptErrorReason;
      prompt: PromptErrorDetails;
      /** Present only when `reason` is "non-interactive" and the cause is known. */
      nonInteractiveReason?: NonInteractiveReason;
    })
  | (ErrorSummaryBase & {
      readonly kind: "stdin";
      reason: StdinErrorReason;
      /** 1-based line, when the failure names a line. */
      line?: number;
      readonly issues?: readonly StdinIssueSummary[];
    })
  | (ErrorSummaryBase & { readonly kind: "exec"; reason: ExecFailureReason })
  | (ErrorSummaryBase & { readonly kind: "exit"; exitCode: number })
  | (ErrorSummaryBase & { readonly kind: "thrown"; value: unknown })
  | (ErrorSummaryBase & { readonly kind: "unexpected" });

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

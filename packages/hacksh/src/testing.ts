import type { AnyCommandDef, RootCommandDef, ResolvedRootNamedArgs } from "./command.ts";
import { activeExecContext, markStubExec } from "./context-store.ts";
import type { HackshError } from "./errors.ts";
import {
  createExecWithRunner,
  formatExecCommand,
  parsePlan,
  type AutocompleteOptions,
  type ConfirmOptions,
  type Exec,
  type ExecCommand,
  type ExecOptions,
  type ExecResult,
  type Prompter,
  type SelectOption,
  type SelectOptions,
  type TextOptions,
} from "@hacksh/runtime";
import {
  type PrintEvent,
  type Printer,
  type TerminalInput,
  type TerminalOutput,
} from "@hacksh/printer";
import { runCommandOutcome, type RunCommandOptions } from "./run.ts";
import type { ArgsSchema, EmptyArgs } from "@hacksh/schema";

const violations = new WeakMap<object, Error>();

function recordViolation(target: object, error: Error): void {
  if (!violations.has(target)) violations.set(target, error);
}

function rejectSetup(target: object, message: string): never {
  const error = new Error(message);
  recordViolation(target, error);
  throw error;
}

function recordedViolation(target: unknown): Error | undefined {
  if (typeof target === "function" || (typeof target === "object" && target !== null)) {
    return violations.get(target);
  }
  return undefined;
}

function throwRecordedViolation(exec: unknown, prompt: unknown): void {
  const setupError = recordedViolation(exec) ?? recordedViolation(prompt);
  if (setupError) throw setupError;
}

export interface StubExecCall {
  /** The command the child process would receive, before `redact` is applied: `{ file, args, cwd }`. */
  command: ExecCommand;
  options: ExecOptions | undefined;
}

export interface StubExecResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

/**
 * Answers one stub exec call. Return `undefined` for an unexpected command, which fails the test
 * setup, and `{}` for an empty successful result.
 */
export type StubExecHandler = (
  call: StubExecCall,
) => StubExecResult | undefined | Promise<StubExecResult | undefined>;

export type StubExec = Exec & { readonly calls: readonly StubExecCall[] };

function execResult(reported: ExecCommand, produced: StubExecResult): ExecResult {
  const stdout = produced.stdout ?? "";
  const stderr = produced.stderr ?? "";
  if (typeof stdout !== "string" || typeof stderr !== "string") {
    throw new Error("Stub exec stdout and stderr must be strings");
  }
  const exitCode = produced.exitCode ?? 0;
  if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) {
    throw new Error("Stub exec exitCode must be an integer from 0 to 255");
  }
  if (exitCode === 0) {
    return { status: "succeeded", command: reported, stdout, stderr, exitCode: 0 };
  }
  return {
    status: "failed",
    command: reported,
    stdout,
    stderr,
    reason: "exit-code",
    exitCode,
  };
}

/**
 * Create an `exec` that answers through `handler` instead of starting a child. It validates
 * options, sends the same `exec` events, and strips one final newline from output like the real `exec`.
 */
export function createStubExec(handler?: StubExecHandler): StubExec {
  const calls: StubExecCall[] = [];
  const exec = ((file: string, args?: readonly string[], options?: ExecOptions) => {
    const context = activeExecContext();
    if (!context) throw new Error("Stub exec must run inside runCommand or runTestCommand");
    let command: ExecCommand;
    try {
      command = parsePlan(file, args, options, context).command;
    } catch (error) {
      return Promise.reject(error);
    }
    const call: StubExecCall = { command, options };
    calls.push(call);
    const invoke = createExecWithRunner(context, async (plan) => {
      const produced = await handler?.(call);
      if (produced === undefined) {
        rejectSetup(exec, `Unexpected command: ${formatExecCommand(plan.command)}`);
      }
      try {
        return execResult(plan.reported, produced);
      } catch (error) {
        if (error instanceof Error) recordViolation(exec, error);
        throw error;
      }
    });
    return invoke(file, args, options);
  }) as StubExec;
  Object.defineProperty(exec, "calls", { get: () => calls, enumerable: true });
  markStubExec(exec);
  return exec;
}

type AnswerKind = "text" | "confirm" | "select" | "autocomplete";

export type StubPromptAnswer =
  | { kind: "text"; value: string }
  | { kind: "confirm"; value: boolean }
  | { kind: "select"; value: unknown }
  | { kind: "autocomplete"; value: unknown }
  | { kind: AnswerKind; error: unknown };

interface ChoicePromptOptions {
  message: string;
  options: readonly SelectOption<string>[];
}

export type StubPromptCall =
  | { kind: "text"; options: TextOptions }
  | { kind: "confirm"; options: ConfirmOptions }
  | { kind: "select"; options: ChoicePromptOptions }
  | { kind: "autocomplete"; options: ChoicePromptOptions };

export interface StubPrompter extends Prompter {
  readonly calls: readonly StubPromptCall[];
}

class QueuePrompter implements StubPrompter {
  readonly #answers: StubPromptAnswer[];
  readonly #calls: StubPromptCall[] = [];

  constructor(answers: readonly StubPromptAnswer[]) {
    this.#answers = [...answers];
  }

  get calls(): readonly StubPromptCall[] {
    return this.#calls;
  }

  async text(options: TextOptions): Promise<string> {
    this.#calls.push({ kind: "text", options });
    const value = this.#value("text", options.message);
    if (typeof value !== "string")
      rejectSetup(this, `Text answer must be a string: ${options.message}`);
    const failure = options.validate?.(value);
    if (typeof failure === "string") {
      rejectSetup(this, failure.length > 0 ? failure : "Text answer was rejected");
    }
    return value;
  }

  async confirm(options: ConfirmOptions): Promise<boolean> {
    this.#calls.push({ kind: "confirm", options });
    const value = this.#value("confirm", options.message);
    if (typeof value !== "boolean") {
      rejectSetup(this, `Confirm answer must be a boolean: ${options.message}`);
    }
    return value;
  }

  async select<const TItem extends SelectOption<string>>(
    options: SelectOptions<TItem>,
  ): Promise<TItem["value"]> {
    this.#calls.push({ kind: "select", options });
    return this.#choice("select", options);
  }

  async autocomplete<const TItem extends SelectOption<string>>(
    options: AutocompleteOptions<TItem>,
  ): Promise<TItem["value"]> {
    this.#calls.push({ kind: "autocomplete", options });
    return this.#choice("autocomplete", options);
  }

  #value(kind: AnswerKind, message: string): unknown {
    const answer = this.#answers.shift();
    if (!answer) rejectSetup(this, `No answer for ${kind} prompt: ${message}`);
    if (answer.kind !== kind) {
      rejectSetup(this, `Expected a ${kind} prompt answer and received ${answer.kind}: ${message}`);
    }
    if ("error" in answer) throw answer.error;
    return answer.value;
  }

  #choice<TItem extends SelectOption<string>>(
    kind: "select" | "autocomplete",
    options: { message: string; options: readonly TItem[] },
  ): TItem["value"] {
    const value = this.#value(kind, options.message);
    const choices = Array.isArray(options.options) ? options.options : [];
    const matched = choices.find((choice) => choice.value === value);
    if (!matched) {
      const shown = JSON.stringify(value) ?? "undefined";
      rejectSetup(this, `Answer ${shown} is not a ${kind} choice: ${options.message}`);
    }
    return matched.value;
  }
}

export function createStubPrompter(answers: readonly StubPromptAnswer[] = []): StubPrompter {
  return new QueuePrompter(answers);
}

export interface TestCommandResult {
  exitCode: number;
  /**
   * The `HackshError` the command reported. A stub exec or prompt call with no valid answer
   * rejects `runTestCommand` instead of setting this.
   */
  error?: HackshError;
  events: readonly PrintEvent[];
  /**
   * Values a pipe command with declared output wrote to stdout, parsed from each written line in
   * order. Writes that failed are left out. Unset for other commands.
   */
  records?: readonly unknown[];
}

type OptionsArg<O> = {} extends O ? [options?: O] : [options: O];

type TestInvocationOptions<Data> = Omit<RunCommandOptions<Data>, "config" | "stdin"> & {
  /** Omit or pass `false` to disable loading. Pass `{ cwd }` to search a real project directory. */
  config?: RunCommandOptions["config"];
  /** Text or a supplied input stream. Omit for immediate EOF. */
  stdin?: TerminalInput | string;
};

function chunkedInput(chunks: readonly Uint8Array[], isTTY: boolean): TerminalInput {
  type Listener = (...args: unknown[]) => void;
  const listeners = new Map<string, Set<Listener>>();
  let started = false;
  let paused = true;

  const emit = (event: string, ...args: unknown[]): void => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };

  return {
    isTTY,
    resume() {
      paused = false;
      if (started) return;
      started = true;
      queueMicrotask(() => {
        if (paused) return;
        for (const chunk of chunks) {
          if (chunk.byteLength > 0) emit("data", chunk);
        }
        emit("end");
      });
    },
    pause() {
      paused = true;
    },
    on(event, listener) {
      let group = listeners.get(event);
      if (!group) {
        group = new Set();
        listeners.set(event, group);
      }
      group.add(listener as Listener);
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener as Listener);
    },
  };
}

/** Create a test input stream that emits the supplied text followed by EOF. */
export function createStubStdin(source?: string, options?: { isTTY?: boolean }): TerminalInput {
  const bytes = new TextEncoder().encode(source);
  return chunkedInput(bytes.byteLength === 0 ? [] : [bytes], options?.isTTY === true);
}

function inputStream(stdin?: TerminalInput | string): TerminalInput {
  return stdin === undefined || typeof stdin === "string" ? createStubStdin(stdin) : stdin;
}

function outputStream(): TerminalOutput {
  return {
    isTTY: false,
    write() {},
  };
}

/**
 * Run a command through `runCommand` with stubbed I/O and record its print events. Rejects when a
 * stub exec or prompt call has no valid answer, even if the command caught that error.
 */
export async function runTestCommand<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  root: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: readonly string[],
  ...[options]: OptionsArg<TestInvocationOptions<NoInfer<Data>>>
): Promise<TestCommandResult> {
  const events: PrintEvent[] = [];
  const prompt = options?.prompt ?? createStubPrompter([]);
  const exec = options?.exec ?? createStubExec();
  const printer: Printer = {
    async print(event) {
      events.push(event);
      await options?.printer?.print(event);
    },
  };
  const platform = options?.platform ?? process.platform;
  const isolated =
    platform === "win32" ? "C:\\hacksh-test-unavailable" : "/hacksh-test-unavailable";
  let config: RunCommandOptions["config"] = options?.config;
  if (
    config === true ||
    (typeof config === "object" &&
      config !== null &&
      !Array.isArray(config) &&
      !("layers" in config) &&
      config.cwd === undefined)
  ) {
    config = { cwd: isolated };
  }
  // The public signature already requires `data` when Data requires it. Spreading that
  // generic parameter makes `data` look optional to the checker.
  const invocation = {
    ...options,
    config,
    env: options?.env ?? {},
    homeDir: options?.homeDir ?? isolated,
    stdin: inputStream(options?.stdin),
    stdout: options?.stdout ?? outputStream(),
    stderr: options?.stderr ?? outputStream(),
    prompt,
    exec,
    printer,
  } as RunCommandOptions<NoInfer<Data>>;
  let outcome: Awaited<ReturnType<typeof runCommandOutcome>>;
  try {
    outcome = await runCommandOutcome(root, argv, invocation, { collectRecords: true });
  } catch (caught) {
    throwRecordedViolation(exec, prompt);
    throw caught;
  }
  throwRecordedViolation(exec, prompt);
  return {
    exitCode: outcome.exitCode,
    ...(outcome.error === undefined ? {} : { error: outcome.error }),
    events,
    ...(outcome.records === undefined ? {} : { records: outcome.records }),
  };
}

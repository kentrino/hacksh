import type { AnyCommandDef, CommandDef, ResolvedRootNamedArgs } from "./command.ts";
import { commandErrorExitCode, reportCommandError } from "./command-error.ts";
import { HackshError } from "./errors.ts";
import {
  activeExecContext,
  createExecWithRunner,
  formatExecCommand,
  type Exec,
  type ExecCommand,
  type ExecOptions,
  type ExecResult,
} from "./exec.ts";
import {
  createPrintQueue,
  type PrintEvent,
  type Printer,
  type TerminalInput,
  type TerminalOutput,
} from "./printer.ts";
import type {
  AutocompleteOptions,
  ConfirmOptions,
  Prompter,
  SelectOption,
  SelectOptions,
  TextOptions,
  WaitOptions,
} from "./prompts.ts";
import { isLoadedConfig } from "./config.ts";
import { runCommand, type RunCommandOptions } from "./run.ts";
import type { ArgsSchema, EmptyArgs } from "./schema.ts";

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
  file: string;
  args: readonly string[] | undefined;
  options: ExecOptions | undefined;
}

export interface StubExecResult {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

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

export function createStubExec(handler?: StubExecHandler): StubExec {
  const calls: StubExecCall[] = [];
  const exec = ((file: string, args?: readonly string[], options?: ExecOptions) => {
    const context = activeExecContext();
    if (!context) throw new Error("Stub exec must run inside runCommand or runTestCommand");
    const call: StubExecCall = {
      file,
      args: args === undefined ? undefined : [...args],
      options,
    };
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
  | { kind: "autocomplete"; options: ChoicePromptOptions }
  | { kind: "wait"; options: WaitOptions | undefined };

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

  async wait<T>(work: () => T | Promise<T>, options?: WaitOptions): Promise<T> {
    this.#calls.push({ kind: "wait", options });
    return work();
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
  error?: HackshError;
  events: readonly PrintEvent[];
}

type OptionsArg<O> = {} extends O ? [options?: O] : [options: O];

type TestInvocationOptions<Data> = Omit<RunCommandOptions<Data>, "stdin"> & {
  stdin?: TerminalInput | TestStdin;
};

export type TestStdin =
  | string
  | { text: string }
  | { json: unknown }
  | { lines: readonly string[] }
  | { jsonLines: readonly unknown[] };

function stringifyTestJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (typeof text !== "string") {
    throw new TypeError("Test stdin JSON value must be serializable");
  }
  return text;
}

function encodeTestStdin(source: TestStdin | undefined): string {
  if (source === undefined || typeof source === "string") return source ?? "";
  if ("text" in source) return source.text;
  if ("json" in source) return stringifyTestJson(source.json);
  if ("lines" in source) return source.lines.join("\n");
  return source.jsonLines.map((line) => stringifyTestJson(line)).join("\n");
}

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

export function createStubStdin(source?: TestStdin, options?: { isTTY?: boolean }): TerminalInput {
  const bytes = new TextEncoder().encode(encodeTestStdin(source));
  return chunkedInput(bytes.byteLength === 0 ? [] : [bytes], options?.isTTY === true);
}

function isTerminalInput(value: TerminalInput | TestStdin): value is TerminalInput {
  return (
    typeof value === "object" &&
    value !== null &&
    "resume" in value &&
    typeof value.resume === "function" &&
    "on" in value
  );
}

function inputStream(stdin?: TerminalInput | TestStdin): TerminalInput {
  if (stdin === undefined) return createStubStdin();
  if (isTerminalInput(stdin)) return stdin;
  return createStubStdin(stdin);
}

function outputStream(): TerminalOutput {
  return {
    isTTY: false,
    write() {},
  };
}

export async function runTestCommand<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  root: CommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: string[],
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
  const queue = createPrintQueue(printer);
  // The public signature already requires `data` when Data requires it. Spreading that
  // generic parameter makes `data` look optional to the checker.
  const platform = options?.platform ?? process.platform;
  const isolated =
    platform === "win32" ? "C:\\hacksh-test-unavailable" : "/hacksh-test-unavailable";
  const config = options?.config;
  const loadsFiles = config === true || (config !== undefined && !isLoadedConfig(config));
  const invocation = {
    ...options,
    env: options?.env ?? {},
    cwd: options?.cwd ?? (loadsFiles ? isolated : undefined),
    homeDir: options?.homeDir ?? isolated,
    stdin: inputStream(options?.stdin),
    stdout: options?.stdout ?? outputStream(),
    stderr: options?.stderr ?? outputStream(),
    prompt,
    exec,
    printer,
  } as RunCommandOptions<NoInfer<Data>>;
  try {
    const exitCode = await runCommand(root, argv, invocation);
    throwRecordedViolation(exec, prompt);
    return { exitCode, events };
  } catch (caught) {
    throwRecordedViolation(exec, prompt);
    if (!(caught instanceof HackshError)) throw caught;
    await reportCommandError(caught, queue);
    await queue.drain();
    return { exitCode: commandErrorExitCode(caught), error: caught, events };
  }
}

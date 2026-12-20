import { activeExecContext, markStubExec } from "@hacksh/context";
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
  type MultiselectOptions,
  type PasswordOptions,
  type Prompter,
  type SelectOption,
  type SelectOptions,
  type TextOptions,
} from "@hacksh/runtime";
import type { TerminalInput } from "@hacksh/plain-printer";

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

export function throwRecordedViolation(exec: unknown, prompt: unknown): void {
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

type AnswerKind = "text" | "password" | "confirm" | "select" | "multiselect" | "autocomplete";

export type StubPromptAnswer =
  | { kind: "text"; value: string }
  | { kind: "password"; value: string }
  | { kind: "confirm"; value: boolean }
  | { kind: "select"; value: unknown }
  | { kind: "multiselect"; value: readonly unknown[] }
  | { kind: "autocomplete"; value: unknown }
  | { kind: AnswerKind; error: unknown };

interface ChoicePromptOptions {
  message: string;
  options: readonly SelectOption<string>[];
}

interface MultiselectPromptOptions extends ChoicePromptOptions {
  initialValues?: readonly string[];
  min?: number;
  max?: number;
}

export type StubPromptCall =
  | { kind: "text"; options: TextOptions }
  | { kind: "password"; options: PasswordOptions }
  | { kind: "confirm"; options: ConfirmOptions }
  | { kind: "select"; options: ChoicePromptOptions }
  | { kind: "multiselect"; options: MultiselectPromptOptions }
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

  async password(options: PasswordOptions): Promise<string> {
    this.#calls.push({ kind: "password", options: { message: options.message } });
    const value = this.#value("password", options.message);
    if (typeof value !== "string") {
      rejectSetup(this, `Password answer must be a string: ${options.message}`);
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

  async multiselect<const TItem extends SelectOption<string>>(
    options: MultiselectOptions<TItem>,
  ): Promise<TItem["value"][]> {
    this.#calls.push({ kind: "multiselect", options });
    const value = this.#value("multiselect", options.message);
    if (!Array.isArray(value)) {
      rejectSetup(this, `Multiselect answer must be an array: ${options.message}`);
    }
    const choices = Array.isArray(options.options) ? options.options : [];
    const min = options.min ?? 0;
    const max = options.max ?? choices.length;
    const seen = new Set<unknown>();
    for (const item of value) {
      if (seen.has(item)) {
        const shown = JSON.stringify(item) ?? "undefined";
        rejectSetup(this, `Duplicate multiselect answer ${shown}: ${options.message}`);
      }
      seen.add(item);
      if (!choices.some((choice) => choice.value === item)) {
        const shown = JSON.stringify(item) ?? "undefined";
        rejectSetup(this, `Answer ${shown} is not a multiselect choice: ${options.message}`);
      }
    }
    if (value.length < min) {
      rejectSetup(this, `Multiselect answer has fewer than ${min} choices: ${options.message}`);
    }
    if (value.length > max) {
      rejectSetup(this, `Multiselect answer has more than ${max} choices: ${options.message}`);
    }
    let ordered: readonly TItem[] = choices;
    if (typeof options.sortBy === "function") {
      const keyed = choices.map((item) => ({ item, key: options.sortBy!(item) }));
      keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      ordered = keyed.map(({ item }) => item);
    }
    return ordered.filter((choice) => seen.has(choice.value)).map((choice) => choice.value);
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

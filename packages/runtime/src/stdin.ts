import { safeParseAsync, type $ZodIssue, type $ZodType as ZodType, type output } from "zod/v4/core";
import type { StdinErrorReason, TerminalInput } from "@hacksh/printer";
import type { TerminalLock } from "./terminal.ts";

/** One schema failure from `stdin.readJson` or `stdin.readJsonLines`. */
export interface StdinIssue {
  message: string;
  path?: readonly PropertyKey[];
  code?: string;
}

/** Convert Zod issues to `StdinIssue`s, dropping Zod-specific fields. */
export function issuesFromZod(issues: readonly $ZodIssue[]): StdinIssue[] {
  return issues.map((issue) => ({
    message: issue.message,
    path: [...issue.path],
    ...(typeof issue.code === "string" ? { code: issue.code } : {}),
  }));
}

export interface StdinErrorOptions extends ErrorOptions {
  reason: StdinErrorReason;
  /** 1-based line number for a JSON Lines failure. */
  line?: number;
  issues?: readonly StdinIssue[];
}

export type StdinErrorFactory = (message: string, options: StdinErrorOptions) => Error;

export interface CreateStdinOptions {
  createError?: StdinErrorFactory;
}

export interface StdinReadOptions {
  allowTTY?: boolean;
}

export interface CommandStdin extends Stdin {
  /** True while a read is in progress, or after a read that stopped before EOF. */
  readonly blocksInheritedStdin: boolean;
}

/**
 * The invocation's standard input. Like `Response.text()`, it can be read once, by any one method:
 * after a read ends, every later read rejects with `HackshStdinError` reason `"consumed"`, even
 * when the first read hit EOF or read empty input.
 */
export interface Stdin {
  readonly isTTY: boolean;
  readText(options?: StdinReadOptions): Promise<string>;
  readJson(options?: StdinReadOptions): Promise<unknown>;
  readJson<T extends ZodType>(schema: T, options?: StdinReadOptions): Promise<output<T>>;
  readLines(options?: StdinReadOptions): AsyncIterable<string>;
  readJsonLines(options?: StdinReadOptions): AsyncIterable<unknown>;
  readJsonLines<T extends ZodType>(schema: T, options?: StdinReadOptions): AsyncIterable<output<T>>;
}

type StdinPhase = "idle" | "reading" | "done";

interface ReadSession {
  close(atEof: boolean): void;
}

type StreamListener = (...args: unknown[]) => void;

function isZodSchema(value: unknown): value is ZodType {
  return typeof value === "object" && value !== null && "_zod" in value;
}

function jsonFailure(reason: "invalid-json" | "invalid-value", line: number | undefined): string {
  if (reason === "invalid-json") {
    return line === undefined ? "Invalid JSON on standard input" : `Invalid JSON on line ${line}`;
  }
  return line === undefined ? "Invalid value on standard input" : `Invalid value on line ${line}`;
}

function defaultStdinError(message: string, options: StdinErrorOptions): Error {
  return new Error(message, options.cause === undefined ? undefined : { cause: options.cause });
}

async function parseJsonValue(
  text: string,
  schema: ZodType | undefined,
  createError: StdinErrorFactory,
  line?: number,
): Promise<unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw createError(jsonFailure("invalid-json", line), {
      reason: "invalid-json",
      cause,
      ...(line === undefined ? {} : { line }),
    });
  }
  if (schema === undefined) return value;
  const parsed = await safeParseAsync(schema, value);
  if (!parsed.success) {
    throw createError(jsonFailure("invalid-value", line), {
      reason: "invalid-value",
      issues: issuesFromZod(parsed.error.issues),
      ...(line === undefined ? {} : { line }),
    });
  }
  return parsed.data;
}

function takeLines(buffer: string): { lines: string[]; rest: string } {
  let body = buffer;
  let held = "";
  if (body.endsWith("\r")) {
    held = "\r";
    body = body.slice(0, -1);
  }
  const parts = body.split(/\r?\n/);
  return { lines: parts.slice(0, -1), rest: `${parts.at(-1) ?? ""}${held}` };
}

function aborted(signal: AbortSignal, createError: StdinErrorFactory): Error {
  return createError("Standard input read aborted", {
    reason: "aborted",
    cause: signal.reason,
  });
}

function closedBeforeEnd(createError: StdinErrorFactory): Error {
  return createError("Standard input closed before it ended", { reason: "input-error" });
}

async function* readChunks(
  input: TerminalInput,
  signal: AbortSignal,
  createError: StdinErrorFactory,
): AsyncGenerator<Uint8Array> {
  const queue: Uint8Array[] = [];
  let ended = false;
  let failure: Error | undefined;
  let waiting: (() => void) | undefined;
  const wake = (): void => {
    const resolve = waiting;
    waiting = undefined;
    resolve?.();
  };
  const onData = (chunk: unknown): void => {
    if (typeof chunk === "string") queue.push(new TextEncoder().encode(chunk));
    else if (chunk instanceof Uint8Array) queue.push(new Uint8Array(chunk));
    else
      failure = createError("Standard input emitted an unsupported chunk", {
        reason: "input-error",
      });
    wake();
  };
  const onEnd = (): void => {
    ended = true;
    wake();
  };
  const onError = (error: unknown): void => {
    const cause = error instanceof Error ? error : new Error(String(error));
    failure = createError("Standard input failed", { reason: "input-error", cause });
    wake();
  };
  const onAbort = (): void => {
    wake();
  };
  const onClose = (): void => {
    if (!failure) {
      if (ended || input.readableEnded === true || input.destroyed !== true) ended = true;
      else failure = closedBeforeEnd(createError);
    }
    wake();
  };
  const listen = input.on.bind(input) as (event: string, listener: StreamListener) => unknown;
  const unlisten = input.removeListener.bind(input) as (
    event: string,
    listener: StreamListener,
  ) => unknown;
  listen("data", onData);
  listen("end", onEnd);
  listen("error", onError);
  listen("close", onClose);
  signal.addEventListener("abort", onAbort);
  const detach = (): void => {
    unlisten("data", onData);
    unlisten("end", onEnd);
    unlisten("error", onError);
    unlisten("close", onClose);
    signal.removeEventListener("abort", onAbort);
    input.pause();
  };

  try {
    if (signal.aborted) throw aborted(signal, createError);
    if (input.readableEnded === true) ended = true;
    else if (input.destroyed === true) failure = closedBeforeEnd(createError);
    else input.resume();
    while (true) {
      if (signal.aborted) throw aborted(signal, createError);
      if (failure) throw failure;
      const next = queue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (ended) return;
      await new Promise<void>((resolve) => {
        waiting = resolve;
      });
    }
  } finally {
    detach();
  }
}

async function readAllText(
  input: TerminalInput,
  signal: AbortSignal,
  createError: StdinErrorFactory,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of readChunks(input, signal, createError)) {
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function* decodeLines(
  input: TerminalInput,
  signal: AbortSignal,
  createError: StdinErrorFactory,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of readChunks(input, signal, createError)) {
    pending += decoder.decode(chunk, { stream: true });
    const split = takeLines(pending);
    pending = split.rest;
    for (const line of split.lines) yield line;
  }
  pending += decoder.decode();
  const split = takeLines(pending);
  for (const line of split.lines) yield line;
  if (split.rest.length > 0) yield split.rest;
}

class StdinController implements Stdin {
  readonly #input: TerminalInput;
  readonly #terminal: TerminalLock;
  readonly #signal: AbortSignal;
  readonly #createError: StdinErrorFactory;
  #phase: StdinPhase = "idle";
  #atEof = false;

  constructor(
    input: TerminalInput,
    terminal: TerminalLock,
    signal: AbortSignal,
    createError: StdinErrorFactory,
  ) {
    this.#input = input;
    this.#terminal = terminal;
    this.#signal = signal;
    this.#createError = createError;
  }

  get isTTY(): boolean {
    return Boolean(this.#input.isTTY);
  }

  get blocksInheritedStdin(): boolean {
    return this.#phase === "reading" || (this.#phase === "done" && !this.#atEof);
  }

  readText(options?: StdinReadOptions): Promise<string> {
    return this.#read(options, (input, signal) => readAllText(input, signal, this.#createError));
  }

  readJson(options?: StdinReadOptions): Promise<unknown>;
  readJson<T extends ZodType>(schema: T, options?: StdinReadOptions): Promise<output<T>>;
  async readJson(
    schemaOrOptions?: ZodType | StdinReadOptions,
    maybeOptions?: StdinReadOptions,
  ): Promise<unknown> {
    const schema = isZodSchema(schemaOrOptions) ? schemaOrOptions : undefined;
    const options = isZodSchema(schemaOrOptions) ? maybeOptions : schemaOrOptions;
    const text = await this.#read(options, (input, signal) =>
      readAllText(input, signal, this.#createError),
    );
    if (text.trim() === "") {
      throw this.#createError("Standard input has no JSON value", { reason: "empty" });
    }
    return parseJsonValue(text, schema, this.#createError);
  }

  readLines(options?: StdinReadOptions): AsyncIterable<string> {
    return this.#readLines(options);
  }

  readJsonLines(options?: StdinReadOptions): AsyncIterable<unknown>;
  readJsonLines<T extends ZodType>(schema: T, options?: StdinReadOptions): AsyncIterable<output<T>>;
  readJsonLines(
    schemaOrOptions?: ZodType | StdinReadOptions,
    maybeOptions?: StdinReadOptions,
  ): AsyncIterable<unknown> {
    const schema = isZodSchema(schemaOrOptions) ? schemaOrOptions : undefined;
    const options = isZodSchema(schemaOrOptions) ? maybeOptions : schemaOrOptions;
    return this.#readJsonLines(schema, options);
  }

  async #read<T>(
    options: StdinReadOptions | undefined,
    read: (input: TerminalInput, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const session = this.#open(options);
    let atEof = false;
    try {
      const value = await read(this.#input, this.#signal);
      atEof = true;
      return value;
    } finally {
      session.close(atEof);
    }
  }

  async *#readLines(options: StdinReadOptions | undefined): AsyncGenerator<string> {
    const session = this.#open(options);
    let atEof = false;
    try {
      yield* decodeLines(this.#input, this.#signal, this.#createError);
      atEof = true;
    } finally {
      session.close(atEof);
    }
  }

  async *#readJsonLines(
    schema: ZodType | undefined,
    options: StdinReadOptions | undefined,
  ): AsyncGenerator<unknown> {
    const session = this.#open(options);
    let atEof = false;
    try {
      let lineNumber = 0;
      for await (const line of decodeLines(this.#input, this.#signal, this.#createError)) {
        lineNumber += 1;
        if (line.trim() === "") continue;
        yield await parseJsonValue(line, schema, this.#createError, lineNumber);
      }
      atEof = true;
    } finally {
      session.close(atEof);
    }
  }

  #open(options: StdinReadOptions | undefined): ReadSession {
    if (this.#phase === "reading") {
      throw this.#createError("Standard input is already being read", { reason: "overlapping" });
    }
    if (this.#phase === "done") {
      throw this.#createError("Standard input has already been read", { reason: "consumed" });
    }
    if (this.isTTY && options?.allowTTY !== true) {
      throw this.#createError(
        "Standard input is a terminal; pipe or redirect input to this command (for example `cat file | <command>` or `<command> < file`)",
        { reason: "tty" },
      );
    }
    if (this.#signal.aborted) {
      throw aborted(this.#signal, this.#createError);
    }
    if (!this.#terminal.acquire("stdin")) {
      const owner = this.#terminal.owner;
      throw this.#createError(
        owner === "prompt"
          ? "Standard input cannot be read while a prompt is active"
          : "Standard input cannot be read while a command is using the terminal",
        { reason: "overlapping" },
      );
    }
    this.#phase = "reading";
    let closed = false;
    return {
      close: (atEof: boolean) => {
        if (closed) return;
        closed = true;
        this.#atEof = atEof;
        this.#phase = "done";
        this.#terminal.release();
      },
    };
  }
}

export function createStdin(
  input: TerminalInput,
  terminal: TerminalLock,
  signal: AbortSignal,
  options?: CreateStdinOptions,
): CommandStdin {
  return new StdinController(input, terminal, signal, options?.createError ?? defaultStdinError);
}

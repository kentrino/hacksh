import { HackshError, type StdinErrorReason, type StdinIssue } from "@hacksh/errors";
import { safeParseAsync, type $ZodIssue, type $ZodType as ZodType, type output } from "zod/v4/core";
import type { TerminalInput } from "@hacksh/plain-printer";
import type { TerminalLock } from "./terminal.ts";

export type { StdinIssue };

/** Convert Zod issues to `StdinIssue`s, dropping Zod-specific fields. */
export function issuesFromZod(issues: readonly $ZodIssue[]): StdinIssue[] {
  return issues.map((issue) => ({
    message: issue.message,
    path: [...issue.path],
    ...(typeof issue.code === "string" ? { code: issue.code } : {}),
  }));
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
 * after a read ends, every later read rejects with `HackshError` (`detail.kind === "stdin"`, `reason: "consumed"`), even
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

function stdinError(
  message: string,
  reason: StdinErrorReason,
  options?: { line?: number; issues?: readonly StdinIssue[]; cause?: unknown },
): HackshError {
  return new HackshError(
    message,
    {
      kind: "stdin",
      reason,
      ...(options?.line === undefined ? {} : { line: options.line }),
      ...(options?.issues === undefined ? {} : { issues: options.issues }),
    },
    options?.cause === undefined ? undefined : { cause: options.cause },
  );
}

async function parseJsonValue(
  text: string,
  schema: ZodType | undefined,
  line?: number,
): Promise<unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw stdinError(jsonFailure("invalid-json", line), "invalid-json", {
      cause,
      ...(line === undefined ? {} : { line }),
    });
  }
  if (schema === undefined) return value;
  const parsed = await safeParseAsync(schema, value);
  if (!parsed.success) {
    throw stdinError(jsonFailure("invalid-value", line), "invalid-value", {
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

function aborted(signal: AbortSignal): HackshError {
  return stdinError("Standard input read aborted", "aborted", { cause: signal.reason });
}

function closedBeforeEnd(): HackshError {
  return stdinError("Standard input closed before it ended", "input-error");
}

async function* readChunks(input: TerminalInput, signal: AbortSignal): AsyncGenerator<Uint8Array> {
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
    else failure = stdinError("Standard input emitted an unsupported chunk", "input-error");
    wake();
  };
  const onEnd = (): void => {
    ended = true;
    wake();
  };
  const onError = (error: unknown): void => {
    const cause = error instanceof Error ? error : new Error(String(error));
    failure = stdinError("Standard input failed", "input-error", { cause });
    wake();
  };
  const onAbort = (): void => {
    wake();
  };
  const onClose = (): void => {
    if (!failure) {
      if (ended || input.readableEnded === true || input.destroyed !== true) ended = true;
      else failure = closedBeforeEnd();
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
    if (signal.aborted) throw aborted(signal);
    if (input.readableEnded === true) ended = true;
    else if (input.destroyed === true) failure = closedBeforeEnd();
    else input.resume();
    while (true) {
      if (signal.aborted) throw aborted(signal);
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

async function readAllText(input: TerminalInput, signal: AbortSignal): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of readChunks(input, signal)) {
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function* decodeLines(input: TerminalInput, signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of readChunks(input, signal)) {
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
  #phase: StdinPhase = "idle";
  #atEof = false;

  constructor(input: TerminalInput, terminal: TerminalLock, signal: AbortSignal) {
    this.#input = input;
    this.#terminal = terminal;
    this.#signal = signal;
  }

  get isTTY(): boolean {
    return Boolean(this.#input.isTTY);
  }

  get blocksInheritedStdin(): boolean {
    return this.#phase === "reading" || (this.#phase === "done" && !this.#atEof);
  }

  readText(options?: StdinReadOptions): Promise<string> {
    return this.#read(options, readAllText);
  }

  readJson(options?: StdinReadOptions): Promise<unknown>;
  readJson<T extends ZodType>(schema: T, options?: StdinReadOptions): Promise<output<T>>;
  async readJson(
    schemaOrOptions?: ZodType | StdinReadOptions,
    maybeOptions?: StdinReadOptions,
  ): Promise<unknown> {
    const schema = isZodSchema(schemaOrOptions) ? schemaOrOptions : undefined;
    const options = isZodSchema(schemaOrOptions) ? maybeOptions : schemaOrOptions;
    const text = await this.#read(options, readAllText);
    if (text.trim() === "") {
      throw stdinError("Standard input has no JSON value", "empty");
    }
    return parseJsonValue(text, schema);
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
      yield* decodeLines(this.#input, this.#signal);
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
      for await (const line of decodeLines(this.#input, this.#signal)) {
        lineNumber += 1;
        if (line.trim() === "") continue;
        yield await parseJsonValue(line, schema, lineNumber);
      }
      atEof = true;
    } finally {
      session.close(atEof);
    }
  }

  #open(options: StdinReadOptions | undefined): ReadSession {
    if (this.#phase === "reading") {
      throw stdinError("Standard input is already being read", "overlapping");
    }
    if (this.#phase === "done") {
      throw stdinError("Standard input has already been read", "consumed");
    }
    if (this.isTTY && options?.allowTTY !== true) {
      throw stdinError(
        "Standard input is a terminal; pipe or redirect input to this command (for example `cat file | <command>` or `<command> < file`)",
        "tty",
      );
    }
    if (this.#signal.aborted) {
      throw aborted(this.#signal);
    }
    if (!this.#terminal.acquire("stdin")) {
      const owner = this.#terminal.owner;
      throw stdinError(
        owner === "prompt"
          ? "Standard input cannot be read while a prompt is active"
          : "Standard input cannot be read while a command is using the terminal",
        "overlapping",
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
): CommandStdin {
  return new StdinController(input, terminal, signal);
}

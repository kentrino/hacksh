import type { AnyCommandDef, RootCommandDef, ResolvedRootNamedArgs } from "./command.ts";
import type { HackshError } from "./errors.ts";
import {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  throwRecordedViolation,
} from "@hacksh/testing";
import {
  type PrintEvent,
  type Printer,
  type TerminalInput,
  type TerminalOutput,
} from "@hacksh/plain-printer";
import { runCommandOutcome, type RunCommandOptions } from "./run.ts";
import type { ArgsSchema, EmptyArgs } from "@hacksh/schema";

export {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  type StubExec,
  type StubExecCall,
  type StubExecHandler,
  type StubExecResult,
  type StubPromptAnswer,
  type StubPromptCall,
  type StubPrompter,
} from "@hacksh/testing";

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

type TestInvocationOptions<Data> = Omit<RunCommandOptions<Data>, "config" | "stdin" | "ui"> & {
  /** Omit or pass `false` to disable loading. Pass `{ cwd }` to search a real project directory. */
  config?: RunCommandOptions["config"];
  /** Text or a supplied input stream. Omit for immediate EOF. */
  stdin?: TerminalInput | string;
};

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

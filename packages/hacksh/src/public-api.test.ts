import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import { z as zod4 } from "zod/v4";
import * as mini from "zod/mini";
import {
  checkPipe,
  defineCommand,
  definePipeCommand,
  describeCommandTree,
  getContext,
  pipe,
  runCommand,
  runMain,
  summarizeUsage,
  withContext,
  HackshError,
  type CommandTreeNode,
  type ConfigErrorReason,
  type ExitCodeCategory,
  type HackshContext,
  parseArgs,
  renderUsage,
  showUsage,
  type ErrorDetailOf,
  type HackshErrorDetail,
  type HackshErrorKind as DetailHackshErrorKind,
  type PipeErrorReason,
  type PromptErrorReason,
  type StdinErrorReason,
  type UsageErrorReason,
  type UsageSummary,
  type ValidationIssueReason,
  type Exec,
  type ExecCommand,
  type ExecFailure,
  type ExecFailureReason,
  type ExecOptions,
  type ExecResult,
  type ExecReturn,
  type ExecSkipped,
  type ExecSuccess,
  type Logger,
  type LogDestination,
  type LogDirDestination,
  type LogFileDestination,
  type LogFileFormat,
  type LogLevel,
  type LogLevelInput,
  type LogRunInfo,
  type Output,
  type PrinterSelectionContext,
  type PrinterSelector,
  type RunCommandOptions,
  type RunMainOptions,
  type CommandDef,
  type NamedCommandDef,
  type RootCommandDef,
  type CommandContext,
  type ParseArgsResult,
  type RawArgs,
  type LoadedConfig,
  type ShowUsageOptions,
  type UsageOptionSummary,
} from "./index.ts";
import type {
  AutocompleteOptions,
  MultiselectOptions,
  NonInteractiveReason,
  PasswordOptions,
  Prompter,
  SelectOption,
  SelectOptions,
  WaitOptions,
} from "./index.ts";
import type { EmptyArgs } from "@hacksh/schema";
import {
  createPlainPrinter,
  resolveTerminalMode,
  type AutocompletePromptState,
  type ExecPrintEvent,
  type Printer,
  type HackshErrorKind,
  type HackshErrorSummary,
  type HackshErrorSummaryKind,
  type LogKind,
  type LogPrintEvent,
  type LogProperties,
  type LogRecord,
  type MultiselectChoiceState,
  type MultiselectPromptState,
  type PasswordPromptState,
  type PlainPrinterOptions,
  type PrintEvent,
  type PromptPrintEvent,
  type PromptState,
  type ResolveTerminalModeOptions,
  type SymbolSet,
  type TerminalInput,
  type TerminalMode,
  type TerminalOutput,
  type WaitPrintEvent,
  type WaitState,
  type NonInteractiveReason as PrinterNonInteractiveReason,
} from "./printer-api.ts";
import {
  getContext as getSubpathContext,
  withContext as withSubpathContext,
  type HackshContext as SubpathHackshContext,
} from "./context.ts";
import { createStubPrompter, runTestCommand, type StubPrompter } from "./testing.ts";

describe("argument metadata types", () => {
  it("types alias, env, and valueName without closing other metadata keys", () => {
    const named = z.string().meta({
      alias: "C",
      env: "GITHUB_TOKEN",
      valueName: "REPO",
      title: "REPO",
      description: "Repository",
      secret: true,
    });
    const several = z.string().meta({ alias: ["v", "V"], env: false });
    const extra = z.string().meta({ note: { kept: true } });
    const fromV4 = zod4.string().meta({ alias: "C", env: false, valueName: "REPO" });
    const miniNamed = mini
      .string()
      .check(mini.meta({ alias: "q", env: "CUSTOM_VALUE", valueName: "VALUE" }));
    expectTypeOf(named).toEqualTypeOf(z.string());
    expectTypeOf(several).toEqualTypeOf(z.string());
    expectTypeOf(extra).toEqualTypeOf(z.string());
    expectTypeOf(fromV4).toEqualTypeOf(zod4.string());
    expectTypeOf(miniNamed).toEqualTypeOf(mini.string());

    // @ts-expect-error alias is a string or an array of strings
    void z.string().meta({ alias: 1 });
    // @ts-expect-error env is a string or false
    void z.string().meta({ env: true });
    // @ts-expect-error valueName is a string
    void z.string().meta({ valueName: false });
    // @ts-expect-error secret is a boolean
    void z.string().meta({ secret: "yes" });
    // @ts-expect-error zod/v4 metadata uses the same fields
    void zod4.string().meta({ alias: 1 });
    // @ts-expect-error mini metadata uses the same fields
    void mini.meta({ alias: 1 });
  });
});

describe("public command execution API", () => {
  it("accepts synchronous and asynchronous integer exit codes", async () => {
    const schema = z.object({ count: z.coerce.number() });
    const sync = defineCommand({ name: "command", args: schema, run: ({ args }) => args.count });
    expectTypeOf(sync).toEqualTypeOf<
      NamedCommandDef<typeof schema, {}> & { rootArgs?: undefined }
    >();
    const result = runCommand(sync, ["--count", "3"]);
    expectTypeOf(result).toEqualTypeOf<Promise<number>>();
    await expect(result).resolves.toBe(3);

    const asyncCommand = defineCommand({
      name: "command",
      async run() {
        return 255;
      },
    });
    expectTypeOf(asyncCommand).toEqualTypeOf<
      NamedCommandDef<EmptyArgs, {}> & { rootArgs?: undefined }
    >();
    const asyncResult = runCommand(asyncCommand, []);
    expectTypeOf(asyncResult).toEqualTypeOf<Promise<number>>();
    await expect(asyncResult).resolves.toBe(255);
  });

  it("returns numeric exit codes through nested routing", async () => {
    const leaf = defineCommand({
      async run() {
        return 7;
      },
    });
    const group = defineCommand({ subCommands: { leaf }, run: () => 42 });
    const root = defineCommand({ name: "command", subCommands: { group }, run: () => 0 });
    const result = runCommand(root, ["group", "leaf"]);
    expectTypeOf(result).toEqualTypeOf<Promise<number>>();
    await expect(result).resolves.toBe(7);
    await expect(runCommand(root, ["group"])).resolves.toBe(42);
    await expect(runCommand(root, [])).resolves.toBe(0);

    const routingOnly = defineCommand({ name: "command", subCommands: { group } });
    expectTypeOf(routingOnly).toEqualTypeOf<
      NamedCommandDef<EmptyArgs, { group: typeof group }> & { rootArgs?: undefined }
    >();
    const routedResult = runCommand(routingOnly, ["group", "leaf"]);
    expectTypeOf(routedResult).toEqualTypeOf<Promise<number>>();
    await expect(routedResult).resolves.toBe(7);

    const inline = defineCommand({
      name: "command",
      subCommands: { group: { subCommands: { leaf: { run: () => 7 } } } },
    });
    const inlineResult = runCommand(inline, ["group", "leaf"]);
    expectTypeOf(inlineResult).toEqualTypeOf<Promise<number>>();
    await expect(inlineResult).resolves.toBe(7);
  });

  it("normalizes sync and async void handlers and builtin results to zero", async () => {
    const sync = defineCommand({ name: "command", run() {} });
    const asyncCommand = defineCommand({ name: "command", async run() {} });
    expectTypeOf(sync).toEqualTypeOf<NamedCommandDef<EmptyArgs, {}> & { rootArgs?: undefined }>();
    expectTypeOf(asyncCommand).toEqualTypeOf<
      NamedCommandDef<EmptyArgs, {}> & { rootArgs?: undefined }
    >();
    const syncResult = runCommand(sync, []);
    const asyncResult = runCommand(asyncCommand, []);
    expectTypeOf(syncResult).toEqualTypeOf<Promise<number>>();
    expectTypeOf(asyncResult).toEqualTypeOf<Promise<number>>();
    await expect(syncResult).resolves.toBe(0);
    await expect(asyncResult).resolves.toBe(0);

    const command = defineCommand({ name: "command", version: "1.0.0", run: () => 42 });
    const events: PrintEvent[] = [];
    const printer: Printer = { print: (event) => void events.push(event) };
    const help = runCommand(command, ["--help"], { printer });
    expectTypeOf(help).toEqualTypeOf<Promise<number>>();
    await expect(help).resolves.toBe(0);
    await expect(runCommand(command, ["--version"], { printer })).resolves.toBe(0);
    expect(events.map(({ type }) => type)).toEqual(["usage", "version"]);
    const empty = defineCommand({ name: "command" });
    expectTypeOf(empty).toEqualTypeOf<NamedCommandDef<EmptyArgs, {}> & { rootArgs?: undefined }>();
    const emptyHelp = runCommand(empty, ["--help"], { printer });
    expectTypeOf(emptyHelp).toEqualTypeOf<Promise<number>>();
    await expect(emptyHelp).resolves.toBe(0);
  });

  it("accepts roots annotated with the exported RootCommandDef type", async () => {
    const start = (root: RootCommandDef) => runCommand(root, []);
    const root: RootCommandDef = defineCommand({ name: "tool", run: () => 4 });
    await expect(start(root)).resolves.toBe(4);
    const withRootArgs = defineCommand({
      name: "tool",
      args: z.object({ verbose: z.boolean().optional() }),
      rootArgs: z.object({ verbose: z.boolean().optional() }),
    });
    // @ts-expect-error A root that sets rootArgs is not a RootCommandDef.
    const rejected: RootCommandDef = withRootArgs;
    void rejected;
  });

  it("accepts ordinary annotated and satisfies handlers with validated arguments", async () => {
    const schema = z.object({ count: z.coerce.number().int().positive() });
    const captured: { doubled?: number; label?: string } = {};
    const annotated = ({ args }: CommandContext<typeof schema>): void => {
      expectTypeOf(args).toEqualTypeOf<{ count: number }>();
      captured.doubled = args.count * 2;
    };
    const precise = (({ args }) => {
      expectTypeOf(args).toEqualTypeOf<{ count: number }>();
      captured.label = String(args.count);
    }) satisfies NonNullable<CommandDef<typeof schema>["run"]>;
    expectTypeOf(precise).returns.toEqualTypeOf<void>();
    const annotatedResult = runCommand(
      defineCommand({ name: "command", args: schema, run: annotated }),
      ["--count", "3"],
    );
    expectTypeOf(annotatedResult).toEqualTypeOf<Promise<number>>();
    await expect(annotatedResult).resolves.toBe(0);
    expect(captured.doubled).toBe(6);
    const preciseCommand = defineCommand({ name: "command", args: schema, run: precise });
    const preciseResult = runCommand(preciseCommand, ["--count", "4"]);
    expectTypeOf(preciseResult).toEqualTypeOf<Promise<number>>();
    await expect(preciseResult).resolves.toBe(0);
    expect(captured.label).toBe("4");
    const onError = vi.fn();
    await expect(runCommand(preciseCommand, ["--count=-1"], { onError })).resolves.toBe(2);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(HackshError));
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ detail: { kind: "validation" } });
  });

  it("composes ordinary functions and selectively recovers application errors", async () => {
    class AppError extends HackshError {}
    const schema = z.object({ count: z.coerce.number() });
    const failure = new AppError("negative count");
    const unexpected = new TypeError("broken dependency");
    const parse = ({ args }: CommandContext<typeof schema>): number => {
      if (args.count < 0) throw failure;
      if (args.count === 0) throw unexpected;
      return args.count;
    };
    const next = vi.fn((count: number) => String(count * 2));
    const captured: string[] = [];
    const composed = async (context: CommandContext<typeof schema>) => {
      captured.push(next(parse(context)));
    };
    const recovered = async (context: CommandContext<typeof schema>) => {
      try {
        return await composed(context);
      } catch (error) {
        if (error instanceof AppError) {
          captured.push("fallback");
          return;
        }
        throw error;
      }
    };
    const command = defineCommand({ name: "command", args: schema, run: composed });
    const onError = vi.fn();
    await expect(runCommand(command, ["--count=-1"], { onError })).resolves.toBe(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(next).not.toHaveBeenCalled();
    const recoveringCommand = defineCommand({ name: "command", args: schema, run: recovered });
    await expect(runCommand(recoveringCommand, ["--count=-1"])).resolves.toBe(0);
    expect(captured).toEqual(["fallback"]);
    await expect(runCommand(recoveringCommand, ["--count=0"])).rejects.toBe(unexpected);
    expect(next).not.toHaveBeenCalled();
    await expect(runCommand(command, ["--count", "3"])).resolves.toBe(0);
    expect(captured).toEqual(["fallback", "6"]);
    expect(next).toHaveBeenCalledExactlyOnceWith(3);
  });

  it("types exit-code handlers and expected error callbacks", () => {
    expectTypeOf<NonNullable<CommandDef["run"]>>().toEqualTypeOf<
      (context: CommandContext<EmptyArgs>) => number | void | Promise<number | void>
    >();
    // @ts-expect-error handlers cannot return application objects
    defineCommand({ run: () => ({ status: "complete" }) });
    // @ts-expect-error handlers cannot return strings
    defineCommand({ run: () => "complete" });
    defineCommand({
      // @ts-expect-error asynchronous handlers cannot return application objects
      async run() {
        return { status: "complete" };
      },
    });
    defineCommand({
      // @ts-expect-error asynchronous handlers cannot return strings
      async run() {
        return "complete";
      },
    });
    expectTypeOf<NonNullable<RunMainOptions["onError"]>>()
      .parameter(0)
      .toEqualTypeOf<HackshError>();
    const cause = new Error("cause");
    class AppError extends HackshError {}
    const error = new AppError("application failed", undefined, { cause });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "AppError", message: "application failed", cause });
  });

  it("exposes validated args and separate invocation input channels", async () => {
    let captured: unknown;
    const command = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      args: z.object({ count: z.coerce.number() }),
      run(context) {
        expectTypeOf(context.args).toEqualTypeOf<{ count: number }>();
        expectTypeOf(context.rawArgs).toEqualTypeOf<RawArgs>();
        expectTypeOf<RawArgs>().toEqualTypeOf<{
          argv: string[];
          unknown: string[];
          passthrough: string[];
        }>();
        expectTypeOf<
          Extract<keyof typeof context, "cmd" | "input" | "extraArgs" | "passthrough">
        >().toEqualTypeOf<never>();
        captured = { args: context.args, rawArgs: context.rawArgs };
      },
    });
    const argv = ["--count", "2", "--unknown", "--", "--forwarded"];
    await expect(runCommand(command, argv)).resolves.toBe(0);
    expect(captured).toEqual({
      args: { count: 2 },
      rawArgs: { argv, unknown: ["--unknown"], passthrough: ["--forwarded"] },
    });
  });
});

describe("public parsing API", () => {
  it("returns validated zod output under args and awaits async validation", async () => {
    const command = defineCommand({
      args: z.object({
        count: z.coerce.number().transform(async (value) => value * 2),
        label: z.string().default("default"),
      }),
    });
    const parsed = parseArgs(command, ["--count", "3"]);
    expectTypeOf(parsed).toEqualTypeOf<
      Promise<ParseArgsResult<NonNullable<typeof command.args>>>
    >();
    expectTypeOf<Awaited<typeof parsed>["args"]>().toEqualTypeOf<{
      count: number;
      label: string;
    }>();
    expectTypeOf<Awaited<typeof parsed>["rawArgs"]>().toEqualTypeOf<RawArgs>();
    await expect(parsed).resolves.toEqual({
      args: { count: 6, label: "default" },
      rawArgs: { argv: ["--count", "3"], unknown: [], passthrough: [] },
    });
  });

  it("infers zod/mini output and throws existing validation errors", async () => {
    const command = defineCommand({
      args: mini.object({ value: mini._default(mini.string(), "mini") }),
    });
    const parsed = parseArgs(command, []);
    expectTypeOf<Awaited<typeof parsed>["args"]>().toEqualTypeOf<{ value: string }>();
    await expect(parsed).resolves.toMatchObject({ args: { value: "mini" } });

    const invalid = defineCommand({ args: z.object({ count: z.coerce.number() }) });
    await expect(parseArgs(invalid, ["--count", "bad"])).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
  });

  it("does not write output or exit", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exit = vi.spyOn(process, "exit");
    const command = defineCommand({ args: z.object({ value: z.string() }) });

    await expect(parseArgs(command, [])).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it("parses only the supplied command segment without subcommand routing", async () => {
    const childRun = vi.fn();
    const child = defineCommand({
      args: z.object({ value: z.string() }),
      run: childRun,
    });
    const root = defineCommand({
      allowUnknownArgs: true,
      args: z.object({ rootValue: z.string().default("root") }),
      subCommands: { child },
    });

    await expect(parseArgs(root, ["child", "--value", "selected"])).resolves.toEqual({
      args: { rootValue: "root" },
      rawArgs: {
        argv: ["child", "--value", "selected"],
        unknown: ["child", "--value", "selected"],
        passthrough: [],
      },
    });
    await expect(parseArgs(root, ["unknown", "--value", "ignored"])).resolves.toMatchObject({
      args: { rootValue: "root" },
    });
    await expect(parseArgs(child, ["--value", "selected"])).resolves.toMatchObject({
      args: { value: "selected" },
    });
    expect(childRun).not.toHaveBeenCalled();
  });

  it("does not treat help or version tokens as validation bypasses", async () => {
    const command = defineCommand({
      version: "1.0.0",
      args: z.object({ value: z.string() }),
    });

    await expect(parseArgs(command, ["--help"])).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
    await expect(parseArgs(command, ["--version"])).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
  });

  it("honors the separator and returns arguments after it as passthrough", async () => {
    const command = defineCommand({ args: z.object({ value: z.string() }) });

    await expect(
      parseArgs(command, ["--value", "before", "--", "--value", "after"]),
    ).resolves.toEqual({
      args: { value: "before" },
      rawArgs: {
        argv: ["--value", "before", "--", "--value", "after"],
        unknown: [],
        passthrough: ["--value", "after"],
      },
    });
    await expect(parseArgs(command, ["--", "--value", "after"])).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
  });

  it("types an optional environment bag on parseArgs", () => {
    expectTypeOf<Parameters<typeof parseArgs>[2]>().toEqualTypeOf<
      | {
          readonly env?: Readonly<Record<string, string | undefined>>;
          readonly config?: LoadedConfig;
        }
      | undefined
    >();
    expectTypeOf<UsageOptionSummary["env"]>().toEqualTypeOf<string | undefined>();
  });
});

describe("readonly argv", () => {
  it("accepts readonly argv without changing it", async () => {
    const schema = z.object({ dryRun: z.boolean().default(false) });
    const command = defineCommand({ name: "command", args: schema, run: () => 0 });
    const argv: readonly string[] = Object.freeze(["--dry-run"]);
    const mutable: string[] = ["--dry-run"];

    expectTypeOf(runCommand).parameter(1).toEqualTypeOf<readonly string[]>();
    expectTypeOf(parseArgs).parameter(1).toEqualTypeOf<readonly string[]>();
    expectTypeOf(runTestCommand).parameter(1).toEqualTypeOf<readonly string[]>();
    expectTypeOf<RunMainOptions["argv"]>().toEqualTypeOf<readonly string[] | undefined>();

    await expect(runCommand(command, argv)).resolves.toBe(0);
    await expect(runCommand(command, mutable)).resolves.toBe(0);
    await expect(parseArgs(command, argv)).resolves.toMatchObject({ args: { dryRun: true } });
    await expect(parseArgs(command, mutable)).resolves.toMatchObject({ args: { dryRun: true } });
    await expect(runTestCommand(command, argv)).resolves.toMatchObject({ exitCode: 0 });
    await expect(runTestCommand(command, mutable)).resolves.toMatchObject({ exitCode: 0 });
    const initialExitCode = process.exitCode;
    try {
      await runMain(command, { argv });
      await runMain(command, { argv: mutable });
    } finally {
      process.exitCode = initialExitCode;
    }

    expect(argv).toEqual(["--dry-run"]);
    expect(mutable).toEqual(["--dry-run"]);
  });

  it("passes a copy of argv to the command rawArgs", async () => {
    let received: string[] | undefined;
    const command = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      run: ({ rawArgs }) => {
        received = rawArgs.argv;
        rawArgs.argv.push("--changed");
        return 0;
      },
    });
    const argv = ["--flag"];
    await expect(runCommand(command, argv)).resolves.toBe(0);
    expect(received).not.toBe(argv);
    expect(argv).toEqual(["--flag"]);
  });

  it("does not export the log destination base type", () => {
    // @ts-expect-error LogDestinationBase is not a public export
    type Base = import("./index.ts").LogDestinationBase;
    expectTypeOf<Base>().toBeAny();
  });
});

describe("public logger API", () => {
  it("infers logger types on the command context and print event", () => {
    defineCommand({
      run({ logger, output, prompt, wait }) {
        expectTypeOf(output).toEqualTypeOf<Output>();
        expectTypeOf<Output["print"]>().toEqualTypeOf<(text: string) => void>();
        expectTypeOf<Output["println"]>().toEqualTypeOf<(text?: string) => void>();
        expectTypeOf<Output["json"]>().toEqualTypeOf<(value: unknown) => void>();
        expectTypeOf(logger).toEqualTypeOf<Logger>();
        expectTypeOf(logger.category).toEqualTypeOf<readonly string[]>();
        expectTypeOf<Logger["info"]>().parameter(0).toEqualTypeOf<string>();
        expectTypeOf<Logger["info"]>().parameter(1).toEqualTypeOf<LogProperties | undefined>();
        expectTypeOf<Logger["error"]>().parameter(0).toEqualTypeOf<string | Error>();
        expectTypeOf(logger.with({ requestId: "1" })).toEqualTypeOf<Logger>();
        expectTypeOf(logger.getChild("child")).toEqualTypeOf<Logger>();
        expectTypeOf<
          Extract<keyof Logger, "select" | "autocomplete" | "confirm" | "text">
        >().toEqualTypeOf<never>();
        expectTypeOf(prompt).toEqualTypeOf<Prompter>();
        expectTypeOf(
          prompt.select({
            message: "Environment",
            options: [{ value: "staging" }, { value: "production" }] as const,
          }),
        ).toEqualTypeOf<Promise<"staging" | "production">>();
        expectTypeOf(
          prompt.autocomplete({
            message: "Language",
            options: [{ value: "typescript" }, { value: "javascript" }],
          }),
        ).toEqualTypeOf<Promise<"typescript" | "javascript">>();
        expectTypeOf<AutocompleteOptions<SelectOption<"one">>["options"]>().toEqualTypeOf<
          readonly SelectOption<"one">[]
        >();
        expectTypeOf<AutocompleteOptions<SelectOption<"one">>["placeholder"]>().toEqualTypeOf<
          string | undefined
        >();
        expectTypeOf<
          Extract<keyof AutocompleteOptions<SelectOption<"one">>, "initialValue">
        >().toEqualTypeOf<never>();
        expectTypeOf(prompt.confirm({ message: "Continue?" })).toEqualTypeOf<Promise<boolean>>();
        expectTypeOf(prompt.text({ message: "Name" })).toEqualTypeOf<Promise<string>>();
        expectTypeOf(wait(async () => ({ count: 3 }), { message: "Counting" })).toEqualTypeOf<
          Promise<{ count: number }>
        >();
        const work = () => "ready" as const;
        expectTypeOf(wait(work, { message: "Loading" })).toEqualTypeOf<Promise<"ready">>();
        expectTypeOf(wait).parameter(1).toEqualTypeOf<WaitOptions>();
        // @ts-expect-error wait requires an options argument
        void wait(work);
        // @ts-expect-error wait options require a message
        void wait(work, {});
        expectTypeOf<Extract<keyof Prompter, "wait">>().toEqualTypeOf<never>();
        expectTypeOf<Extract<keyof StubPrompter, "wait">>().toEqualTypeOf<never>();
        // @ts-expect-error wait is not a prompt
        void createStubPrompter().wait;
      },
    });

    expectTypeOf<LogLevel>().toEqualTypeOf<
      "trace" | "debug" | "info" | "warning" | "error" | "fatal"
    >();
    expectTypeOf<LogLevelInput>().toEqualTypeOf<LogLevel | "warn">();
    expectTypeOf<LogRecord["level"]>().toEqualTypeOf<LogLevel>();
    expectTypeOf<LogFileFormat>().toEqualTypeOf<"jsonl" | "text">();
    expectTypeOf<RunCommandOptions["logLevel"]>().toEqualTypeOf<LogLevelInput | undefined>();
    expectTypeOf<RunMainOptions["logLevel"]>().toEqualTypeOf<LogLevelInput | undefined>();
    expectTypeOf<LogDestination["level"]>().toEqualTypeOf<LogLevelInput | undefined>();
    expectTypeOf<RunCommandOptions["log"]>().toEqualTypeOf<
      LogDestination | readonly LogDestination[] | undefined
    >();
    expectTypeOf<RunMainOptions["log"]>().toEqualTypeOf<
      LogDestination | readonly LogDestination[] | undefined
    >();
    const fileDest: LogDestination = {
      file: "app.log",
      append: false,
      format: "text",
      level: "warn",
    };
    const dirDest: LogDestination = {
      dir: ".logs",
      filename: (info: LogRunInfo) => `${info.category.join("-")}-${info.pid}.jsonl`,
      format: "jsonl",
      level: "debug",
    };
    expectTypeOf(fileDest).toMatchTypeOf<LogDestination>();
    expectTypeOf(dirDest).toMatchTypeOf<LogDestination>();
    expectTypeOf<LogFileDestination>().toMatchTypeOf<LogDestination>();
    expectTypeOf<LogDirDestination>().toMatchTypeOf<LogDestination>();
    // @ts-expect-error file and dir cannot be combined in one destination
    const bothDest: LogDestination = { file: "app.log", dir: ".logs" };
    void bothDest;
    expectTypeOf<LogKind>().toEqualTypeOf<"message" | "step" | "success">();
    expectTypeOf<HackshErrorSummaryKind>().toEqualTypeOf<HackshErrorSummary["kind"]>();
    expectTypeOf<HackshErrorSummaryKind>().toEqualTypeOf<
      | "config"
      | "error"
      | "exec"
      | "exit"
      | "pipe"
      | "prompt"
      | "stdin"
      | "usage"
      | "validation"
      | "thrown"
      | "unexpected"
    >();
    expectTypeOf<HackshErrorKind>().toEqualTypeOf<HackshErrorSummaryKind>();
    expectTypeOf<DetailHackshErrorKind>().toEqualTypeOf<
      "config" | "error" | "exec" | "exit" | "pipe" | "prompt" | "stdin" | "usage" | "validation"
    >();
    expectTypeOf<HackshError["detail"]>().toEqualTypeOf<HackshErrorDetail>();
    expectTypeOf<LogPrintEvent["record"]>().toEqualTypeOf<LogRecord>();
    expectTypeOf<PromptPrintEvent>().toMatchTypeOf<PrintEvent>();
    expectTypeOf<ExecPrintEvent>().toMatchTypeOf<PrintEvent>();
    expectTypeOf<RunCommandOptions["stdin"]>().toEqualTypeOf<TerminalInput | undefined>();
    expectTypeOf<RunCommandOptions["signal"]>().toEqualTypeOf<AbortSignal | undefined>();
    expectTypeOf<
      Parameters<NonNullable<CommandDef["run"]>>[0]["signal"]
    >().toEqualTypeOf<AbortSignal>();
    expectTypeOf<ErrorDetailOf<"exit">["exitCode"]>().toEqualTypeOf<number>();
    const inspectPrompt = (state: PromptState): void => {
      if (state.kind === "select") expectTypeOf(state.value).toEqualTypeOf<string>();
      else if (state.kind === "multiselect") {
        expectTypeOf(state).toEqualTypeOf<MultiselectPromptState>();
        expectTypeOf(state.values).toEqualTypeOf<readonly string[]>();
        expectTypeOf(state.choices).toEqualTypeOf<readonly MultiselectChoiceState[]>();
        expectTypeOf(state.min).toEqualTypeOf<number>();
        expectTypeOf(state.max).toEqualTypeOf<number>();
      } else if (state.kind === "confirm") expectTypeOf(state.value).toEqualTypeOf<boolean>();
      else if (state.kind === "password") {
        expectTypeOf(state).toEqualTypeOf<PasswordPromptState>();
        // @ts-expect-error PasswordPromptState must never expose the secret value
        void state.value;
      } else if (state.kind === "autocomplete") {
        expectTypeOf(state).toEqualTypeOf<AutocompletePromptState>();
        expectTypeOf(state.value).toEqualTypeOf<string | undefined>();
        expectTypeOf(state.query).toEqualTypeOf<string>();
        expectTypeOf(state.phase).toEqualTypeOf<"input" | "select">();
      } else expectTypeOf(state.value).toEqualTypeOf<string>();
    };
    expectTypeOf(inspectPrompt).toBeFunction();
    expectTypeOf<PromptState["kind"]>().toEqualTypeOf<
      "select" | "multiselect" | "confirm" | "text" | "password" | "autocomplete"
    >();
    expectTypeOf<PasswordOptions>().toEqualTypeOf<{ message: string }>();
    expectTypeOf<MultiselectOptions<{ value: "a" | "b" }>["initialValues"]>().toEqualTypeOf<
      readonly ("a" | "b")[] | undefined
    >();
    expectTypeOf<WaitPrintEvent>().toMatchTypeOf<PrintEvent>();
    expectTypeOf<WaitPrintEvent>().toEqualTypeOf<{ type: "wait"; wait: WaitState }>();
    expectTypeOf<WaitState["frame"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<WaitState["end"]>().toEqualTypeOf<"done" | "vanish" | undefined>();
    expectTypeOf<WaitState["failed"]>().toEqualTypeOf<true | undefined>();
    expectTypeOf<NonInteractiveReason>().toEqualTypeOf<PrinterNonInteractiveReason>();
    expectTypeOf<NonInteractiveReason>().toEqualTypeOf<"ci" | "stdin-not-tty" | "stderr-not-tty">();
    expectTypeOf<ErrorDetailOf<"prompt">["nonInteractiveReason"]>().toEqualTypeOf<
      NonInteractiveReason | undefined
    >();
    expectTypeOf(
      new HackshError("no", {
        kind: "prompt",
        reason: "cancelled",
        prompt: { kind: "text", message: "Name" },
      }),
    ).toMatchTypeOf<Error>();
  });
});

describe("public prompt API", () => {
  it("infers inline item metadata and literal values without const assertions", () => {
    defineCommand({
      run({ prompt }) {
        expectTypeOf(
          prompt.select({
            message: "Environment",
            options: [
              { value: "staging", priority: 2 },
              { value: "production", priority: 1 },
            ],
            initialValue: "staging",
            sortBy(item) {
              expectTypeOf(item.value).toEqualTypeOf<"staging" | "production">();
              expectTypeOf(item.priority).toEqualTypeOf<1 | 2>();
              // @ts-expect-error contextual items have only the supplied metadata
              void item.missing;
              return item.priority;
            },
          }),
        ).toEqualTypeOf<Promise<"staging" | "production">>();
        expectTypeOf(
          prompt.autocomplete({
            message: "Language",
            options: [
              { value: "typescript", group: "typed" },
              { value: "javascript", group: "dynamic" },
            ],
            sortBy(item) {
              expectTypeOf(item.value).toEqualTypeOf<"typescript" | "javascript">();
              expectTypeOf(item.group).toEqualTypeOf<"typed" | "dynamic">();
              // @ts-expect-error contextual items have only the supplied metadata
              void item.missing;
              return item.group;
            },
          }),
        ).toEqualTypeOf<Promise<"typescript" | "javascript">>();
        const invalidInitialValue = prompt.select({
          message: "Environment",
          options: [{ value: "staging" }, { value: "production" }],
          // @ts-expect-error initialValue cannot add another value to the inferred union
          initialValue: "development",
        });
        expectTypeOf(invalidInitialValue).toEqualTypeOf<Promise<"staging" | "production">>();
        expectTypeOf(
          prompt.multiselect({
            message: "Packages",
            options: [
              { value: "cli", priority: 2 },
              { value: "core", priority: 1 },
            ],
            initialValues: ["core"],
            min: 1,
            max: 2,
            sortBy(item) {
              expectTypeOf(item.value).toEqualTypeOf<"cli" | "core">();
              expectTypeOf(item.priority).toEqualTypeOf<1 | 2>();
              // @ts-expect-error contextual items have only the supplied metadata
              void item.missing;
              return item.priority;
            },
          }),
        ).toEqualTypeOf<Promise<("cli" | "core")[]>>();
        const invalidInitialValues = prompt.multiselect({
          message: "Packages",
          options: [{ value: "cli" }, { value: "core" }],
          // @ts-expect-error initialValues cannot widen the inferred option union
          initialValues: ["other"],
        });
        expectTypeOf(invalidInitialValues).toEqualTypeOf<Promise<("cli" | "core")[]>>();
        expectTypeOf(prompt.password({ message: "API token" })).toEqualTypeOf<Promise<string>>();
      },
    });
  });

  it("preserves readonly whole-item types in options and sort callbacks", () => {
    const options = [
      { value: "staging", priority: 2, label: "Staging" },
      { value: "production", priority: 1, label: "Production" },
    ] as const;
    type Item = (typeof options)[number];
    expectTypeOf<SelectOptions<Item>["options"]>().toEqualTypeOf<readonly Item[]>();
    expectTypeOf<AutocompleteOptions<Item>["options"]>().toEqualTypeOf<readonly Item[]>();
    expectTypeOf<SelectOptions<Item>["initialValue"]>().toEqualTypeOf<
      "staging" | "production" | undefined
    >();
    expectTypeOf<NonNullable<SelectOptions<Item>["sortBy"]>>().toEqualTypeOf<
      (item: Item) => string | number
    >();
    expectTypeOf<NonNullable<AutocompleteOptions<Item>["sortBy"]>>().toEqualTypeOf<
      (item: Item) => string | number
    >();
    // @ts-expect-error choice options take whole items, not the former value-only generic
    type OldSelectOptions = SelectOptions<"staging">;
    // @ts-expect-error autocomplete options also take whole items
    type OldAutocompleteOptions = AutocompleteOptions<"staging">;
    expectTypeOf<OldSelectOptions>().toBeObject();
    expectTypeOf<OldAutocompleteOptions>().toBeObject();

    defineCommand({
      run({ prompt }) {
        expectTypeOf(
          prompt.select({
            message: "Environment",
            options,
            initialValue: "production",
            sortBy(item) {
              expectTypeOf(item).toEqualTypeOf<Item>();
              return item.priority;
            },
          }),
        ).toEqualTypeOf<Promise<"staging" | "production">>();
        expectTypeOf(
          prompt.autocomplete({
            message: "Environment",
            options,
            sortBy(item) {
              expectTypeOf(item).toEqualTypeOf<Item>();
              return item.label;
            },
          }),
        ).toEqualTypeOf<Promise<"staging" | "production">>();
        void prompt.select({
          message: "Environment",
          options,
          // @ts-expect-error readonly inputs cannot be widened by initialValue either
          initialValue: "development",
        });
      },
    });
  });
});

describe("public exec API", () => {
  it("types context exec and narrows results by status and reason", () => {
    defineCommand({
      async run({ exec }) {
        expectTypeOf(exec).toEqualTypeOf<Exec>();
        expectTypeOf(exec("git", ["status"])).toEqualTypeOf<Promise<ExecSuccess>>();
        expectTypeOf(exec("git", [], { cwd: "/repo", reject: true })).toEqualTypeOf<
          Promise<ExecSuccess>
        >();
        expectTypeOf(exec("git", [], { reject: undefined })).toEqualTypeOf<Promise<ExecSuccess>>();
        expectTypeOf(exec("git", [], { reject: false })).toEqualTypeOf<Promise<ExecResult>>();
        const reject: boolean = Math.random() > 0.5;
        expectTypeOf(exec("git", [], { reject })).toEqualTypeOf<Promise<ExecResult>>();
        const options: ExecOptions = {};
        expectTypeOf(exec("git", [], options)).toEqualTypeOf<Promise<ExecSkipped | ExecResult>>();
        expectTypeOf(
          exec("git", [], {
            input: "data",
            stdin: "pipe",
            stdout: "inherit",
            stderr: "pipe",
            interactive: true,
            display: false,
            redact: ["token"],
          }),
        ).toEqualTypeOf<Promise<ExecSuccess>>();
        // @ts-expect-error input cannot be combined with inherited stdin
        void exec("git", [], { input: "data", stdin: "inherit" });
        const inheritedInput: ExecOptions = { input: "data", stdin: "inherit" };
        expectTypeOf(exec("git", [], inheritedInput)).toEqualTypeOf<
          Promise<ExecSkipped | ExecResult>
        >();
        // @ts-expect-error env values must be strings or undefined
        void exec("git", [], { env: { A: 1 } });
        // @ts-expect-error a misspelled option is rejected next to a valid one
        void exec("git", [], { cwd: ".", rejct: false });
        // @ts-expect-error a misspelled option is rejected on its own
        void exec("git", [], { rejct: false });
        expectTypeOf(exec("git", [], { reject: true })).toEqualTypeOf<Promise<ExecSuccess>>();
        expectTypeOf(exec("git", [], {})).toEqualTypeOf<Promise<ExecSuccess>>();
        expectTypeOf(exec("git", ["push"], { dryRun: false })).toEqualTypeOf<
          Promise<ExecSuccess>
        >();
        expectTypeOf(exec("git", ["push"], { dryRun: true })).toEqualTypeOf<Promise<ExecSkipped>>();
        expectTypeOf(exec("git", ["push"], { dryRun: true, reject: false })).toEqualTypeOf<
          Promise<
            | ExecSkipped
            | {
                status: "failed";
                command: ExecCommand;
                stdout: string;
                stderr: string;
                reason: "aborted";
              }
          >
        >();
        const dryRun: boolean = Math.random() > 0.5;
        expectTypeOf(exec("git", ["push"], { dryRun })).toEqualTypeOf<
          Promise<ExecSkipped | ExecSuccess>
        >();
        expectTypeOf(exec("git", ["push"], { dryRun, reject: false })).toEqualTypeOf<
          Promise<ExecSkipped | ExecResult>
        >();
        const skipped = await exec("git", ["push"], { dryRun: true });
        expectTypeOf(skipped).toEqualTypeOf<ExecSkipped>();
        expectTypeOf(skipped.command).toEqualTypeOf<ExecCommand>();
        // @ts-expect-error a skipped result has no stdout
        void skipped.stdout;
        // @ts-expect-error a skipped result has no stderr
        void skipped.stderr;
        // @ts-expect-error a skipped result has no exit code
        void skipped.exitCode;
        // @ts-expect-error a skipped result is not a success
        const skippedAsSuccess: ExecSuccess = skipped;
        void skippedAsSuccess;
        const branched = await exec("git", ["push"], { dryRun, reject: false });
        if (branched.status === "skipped") {
          expectTypeOf(branched).toEqualTypeOf<ExecSkipped>();
          // @ts-expect-error a skipped branch has no stdout
          void branched.stdout;
        } else if (branched.status === "succeeded") {
          expectTypeOf(branched).toEqualTypeOf<ExecSuccess>();
          expectTypeOf(branched.exitCode).toEqualTypeOf<0>();
        } else {
          expectTypeOf(branched.reason).toEqualTypeOf<ExecFailureReason>();
        }

        const result = await exec("git", [], { reject: false });
        // @ts-expect-error exitCode exists only after narrowing
        void result.exitCode;
        if (result.status === "succeeded") {
          expectTypeOf(result).toEqualTypeOf<ExecSuccess>();
          expectTypeOf(result.exitCode).toEqualTypeOf<0>();
          // @ts-expect-error a success has no failure reason
          void result.reason;
          return;
        }
        expectTypeOf(result.reason).toEqualTypeOf<ExecFailureReason>();
        expectTypeOf(result.command).toEqualTypeOf<ExecCommand>();
        expectTypeOf(result.stdout).toEqualTypeOf<string>();
        if (result.reason === "exit-code") expectTypeOf(result.exitCode).toEqualTypeOf<number>();
        if (result.reason === "signal") expectTypeOf(result.signal).toEqualTypeOf<string>();
        if (result.reason === "spawn") expectTypeOf(result.error).toEqualTypeOf<Error>();
        if (result.reason === "timeout") {
          // @ts-expect-error hacksh-initiated terminations carry no exit details
          void result.exitCode;
        }
        if (result.reason === "non-interactive" || result.reason === "overlapping") {
          expectTypeOf(result.stdout).toEqualTypeOf<string>();
          // @ts-expect-error terminal refusals carry no exit details
          void result.exitCode;
        }
      },
    });

    expectTypeOf<ExecFailureReason>().toEqualTypeOf<
      | "exit-code"
      | "signal"
      | "spawn"
      | "timeout"
      | "aborted"
      | "output-limit"
      | "non-interactive"
      | "overlapping"
    >();
    expectTypeOf<ExecResult>().toEqualTypeOf<ExecSuccess | ExecFailure>();
    expectTypeOf<ExecReturn<{ readonly reject: false }>>().toEqualTypeOf<ExecResult>();
    expectTypeOf<ExecReturn<{}>>().toEqualTypeOf<ExecSuccess>();
    expectTypeOf<ExecReturn<{ readonly dryRun: true }>>().toEqualTypeOf<ExecSkipped>();
    expectTypeOf<ExecReturn<{ readonly dryRun: false }>>().toEqualTypeOf<ExecSuccess>();
    expectTypeOf<ExecReturn<{ readonly dryRun: boolean; readonly reject: false }>>().toEqualTypeOf<
      ExecSkipped | ExecResult
    >();
    expectTypeOf<ExecSkipped extends ExecSuccess ? true : false>().toEqualTypeOf<false>();
    expectTypeOf<ErrorDetailOf<"exec">["result"]>().toEqualTypeOf<ExecFailure>();
    expectTypeOf<ExecCommand>().toEqualTypeOf<{
      file: string;
      args: readonly string[];
      cwd: string | undefined;
    }>();
  });

  it("accepts a fake exec on a directly invoked run", async () => {
    const fake: Exec = async (file, args = []) =>
      ({
        status: "succeeded",
        command: { file, args, cwd: undefined },
        stdout: "main",
        stderr: "",
        exitCode: 0,
      }) as never;
    let branch: string | undefined;
    const command = defineCommand({
      async run({ exec }) {
        branch = (await exec("git", ["branch", "--show-current"])).stdout;
      },
    });
    const context = { exec: fake } as Parameters<NonNullable<typeof command.run>>[0];
    await command.run?.(context);
    expect(branch).toBe("main");
  });
});

describe("public usage API", () => {
  it("emits direct usage through a typed printer", async () => {
    const print = vi.fn<Printer["print"]>();
    const printer: Printer = { print };
    const command = defineCommand({ name: "tool" });

    expectTypeOf<RunCommandOptions["printer"]>().toEqualTypeOf<Printer | undefined>();
    expectTypeOf<RunMainOptions["printer"]>().toEqualTypeOf<Printer | undefined>();
    expectTypeOf<ShowUsageOptions["printer"]>().toEqualTypeOf<Printer | undefined>();
    await showUsage(command, { printer, stream: "stderr" });

    expect(print).toHaveBeenCalledWith({
      type: "usage",
      usage: expect.objectContaining({ name: "tool", synopsis: "tool [OPTIONS]" }),
      text: expect.stringContaining("USAGE tool"),
      stream: "stderr",
    });
    const event = print.mock.calls[0]![0] as PrintEvent;
    expect(event).not.toHaveProperty("command");
    if (event.type === "usage") {
      expect(event.usage).toEqual({
        name: "tool",
        heading: "tool",
        synopsis: "tool [OPTIONS]",
        arguments: [],
        options: [],
        rootOptions: [],
        commands: [],
        builtins: [{ name: "help", flags: ["-h", "--help"], description: "Show help" }],
      });
    }
  });

  it("exposes terminal mode separately from printer and run options", () => {
    expectTypeOf<TerminalMode>().toEqualTypeOf<{
      readonly interactive: boolean;
      readonly nonInteractiveReason?: "ci" | "stdin-not-tty" | "stderr-not-tty";
      readonly color: { stdout: boolean; stderr: boolean };
    }>();
    expectTypeOf<ResolveTerminalModeOptions>().toEqualTypeOf<{
      readonly env?: Readonly<Record<string, string | undefined>>;
      readonly stdinIsTTY?: boolean;
      readonly stdoutIsTTY?: boolean;
      readonly stderrIsTTY?: boolean;
    }>();
    expectTypeOf(resolveTerminalMode).toEqualTypeOf<
      (options?: ResolveTerminalModeOptions) => TerminalMode
    >();
    type RunOutputFields = {
      env?: Readonly<Record<string, string | undefined>>;
      log?: LogDestination | readonly LogDestination[];
      logLevel?: LogLevelInput;
      stdin?: TerminalInput;
      stdout?: TerminalOutput;
      stderr?: TerminalOutput;
    };
    expectTypeOf<Pick<RunCommandOptions, keyof RunOutputFields>>().toEqualTypeOf<RunOutputFields>();
    expectTypeOf<Pick<RunMainOptions, keyof RunOutputFields>>().toEqualTypeOf<RunOutputFields>();
    expectTypeOf<PlainPrinterOptions>().toEqualTypeOf<{
      color?: boolean | { stdout: boolean; stderr: boolean };
      symbols?: "unicode" | "ascii";
      stdout?: TerminalOutput;
      stderr?: TerminalOutput;
    }>();
    expectTypeOf(createPlainPrinter).parameter(0).toEqualTypeOf<PlainPrinterOptions | undefined>();
    expectTypeOf<SymbolSet>().toEqualTypeOf<"unicode" | "ascii">();
  });

  it("rejects symbols as a run option and takes them from the printer", () => {
    const printer = createPlainPrinter({ symbols: "ascii" });
    const commandOptions: RunCommandOptions[] = [
      // @ts-expect-error symbols belong to createPlainPrinter, not the run options
      { symbols: "ascii" },
      { printer },
    ];
    const mainOptions: RunMainOptions[] = [
      // @ts-expect-error symbols belong to createPlainPrinter, not the run options
      { symbols: "ascii" },
      { printer },
    ];
    const command = defineCommand({ name: "tool" });
    const typeOnly = () => {
      // @ts-expect-error symbols belong to createPlainPrinter, not the run options
      void runMain(command, { symbols: "ascii" });
      // @ts-expect-error symbols belong to createPlainPrinter, not the run options
      void runCommand(command, [], { symbols: "ascii" });
      // @ts-expect-error symbols belong to createPlainPrinter, not the run options
      void runTestCommand(command, [], { symbols: "ascii" });
      void runMain(command, { printer });
    };
    expect([commandOptions, mainOptions, typeOnly]).toHaveLength(3);
  });

  it("omits hidden subcommands from parent and nested listings", async () => {
    const group = defineCommand({
      subCommands: {
        "nested-visible": defineCommand({ description: "Nested public command" }),
        "nested-hidden": defineCommand({
          description: "Nested implementation detail",
          hidden: true,
        }),
      },
    });
    const command = defineCommand({
      name: "tool",
      subCommands: {
        visible: defineCommand({ description: "Shown by default" }),
        explicit: defineCommand({ description: "Explicitly shown", hidden: false }),
        internal: defineCommand({ description: "Implementation detail", hidden: true }),
        group,
      },
    });

    const usage = renderUsage(command);
    expect(usage).toContain("USAGE tool [OPTIONS] <COMMAND>");
    expect(usage).toContain("visible  Shown by default");
    expect(usage).toContain("explicit  Explicitly shown");
    expect(usage).toContain("group");
    expect(usage).not.toContain("internal");

    const written: string[] = [];
    await showUsage(command, {
      printer: {
        print(event) {
          if (event.type === "usage") written.push(event.text);
        },
      },
    });
    expect(written).toEqual([usage]);

    const nestedUsage = renderUsage(group);
    expect(nestedUsage).toContain("nested-visible  Nested public command");
    expect(nestedUsage).not.toContain("nested-hidden");
  });

  it("prints help with the built-in printer when printer is omitted", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await showUsage(defineCommand({ name: "tool" }));
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]?.[0])).toContain("USAGE tool");
    } finally {
      log.mockRestore();
    }
  });

  it("shares rendering, awaits async printers, and keeps rendering synchronous and side-effect free", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exit = vi.spyOn(process, "exit");
    const command = defineCommand({
      name: "tool",
      args: z.object({ value: z.string().describe("A value") }),
    });

    const rendered = renderUsage(command);
    expectTypeOf(rendered).toEqualTypeOf<string>();
    const text = rendered;
    expect(text).toContain("USAGE tool [OPTIONS]");
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();

    const written: string[] = [];
    const result = showUsage(command, {
      printer: {
        async print(event) {
          await Promise.resolve();
          if (event.type === "usage") written.push(event.text);
        },
      },
    });
    expectTypeOf(result).toEqualTypeOf<Promise<void>>();
    await result;
    expect(written).toEqual([text]);
  });

  it.each(["NO_COLOR", "CI"])(
    "keeps rendered and emitted usage ANSI-free under %s",
    async (key) => {
      vi.stubEnv(key, "1");
      const command = defineCommand({
        name: "tool",
        args: z.object({ value: z.string().describe("A value") }),
      });
      const rendered = renderUsage(command);
      const written: string[] = [];
      await showUsage(command, {
        printer: {
          print(event) {
            if (event.type === "usage") written.push(event.text);
          },
        },
      });
      expect(rendered).not.toContain(`${String.fromCodePoint(27)}[`);
      expect(written).toEqual([rendered]);
    },
  );
});

describe("public pipe check API", () => {
  it("checks adjacent pipe commands at compile time", () => {
    const listPackages = definePipeCommand({
      name: "list-packages",
      output: pipe.jsonLines(z.object({ name: z.string().min(1), private: z.boolean() })),
      run() {},
    });
    const onlyPublic = definePipeCommand({
      name: "only-public",
      input: pipe.jsonLines(z.object({ name: z.string(), private: z.boolean() })),
      output: pipe.jsonLines(z.object({ name: z.string() })),
      run() {},
    });
    expectTypeOf(checkPipe(listPackages, onlyPublic)).toEqualTypeOf<void>();
    // @ts-expect-error list-packages declares no input
    checkPipe(onlyPublic, listPackages);
  });
});

describe("public selectPrinter API", () => {
  it("infers root named args without positionals on runCommand and runMain and rejects fixed printer combinations", () => {
    const rootSchema = z.object({
      positionals: z.tuple([z.string()]).optional(),
      ascii: z.boolean().default(false),
      format: z.enum(["text", "json"]).default("text"),
    });
    const child = defineCommand({
      args: z.object({ target: z.string().default("all") }),
      run() {},
    });
    const root = defineCommand({
      name: "tool",
      args: rootSchema,
      subCommands: { child },
      run() {},
    });
    const fixed: Printer = { print: () => undefined };

    type ExpectedRootArgs = { ascii: boolean; format: "text" | "json" };
    expectTypeOf<PrinterSelectionContext<ExpectedRootArgs>>().toEqualTypeOf<{
      readonly rootArgs: ExpectedRootArgs;
      readonly mode: TerminalMode;
    }>();
    expectTypeOf<PrinterSelector<ExpectedRootArgs>>().toEqualTypeOf<
      (context: PrinterSelectionContext<ExpectedRootArgs>) => Printer | undefined
    >();

    const checkTypes = () => {
      void runCommand(root, ["child"], {
        selectPrinter({ rootArgs, mode }) {
          expectTypeOf(rootArgs).toEqualTypeOf<ExpectedRootArgs>();
          expectTypeOf<Extract<keyof typeof rootArgs, "positionals">>().toEqualTypeOf<never>();
          expectTypeOf(mode).toEqualTypeOf<TerminalMode>();
          return rootArgs.ascii ? createPlainPrinter({ symbols: "ascii" }) : undefined;
        },
      });
      void runMain(root, {
        argv: ["child"],
        selectPrinter({ rootArgs, mode }) {
          expectTypeOf(rootArgs).toEqualTypeOf<ExpectedRootArgs>();
          expectTypeOf<Extract<keyof typeof rootArgs, "positionals">>().toEqualTypeOf<never>();
          expectTypeOf(mode).toEqualTypeOf<TerminalMode>();
          return undefined;
        },
      });
      void runCommand(root, ["child"], {
        printer: fixed,
        // @ts-expect-error printer and selectPrinter cannot both be set
        selectPrinter: () => undefined,
      });
      void runMain(root, {
        argv: ["child"],
        printer: fixed,
        // @ts-expect-error printer and selectPrinter cannot both be set
        selectPrinter: () => undefined,
      });
      void showUsage(root, {
        // @ts-expect-error showUsage only accepts a fixed printer
        selectPrinter: () => undefined,
      });
      const wrapRunCommand = (options: RunCommandOptions) => runCommand(root, [], options);
      const wrapRunMain = (options: RunMainOptions) => runMain(root, options);
      const wrapRunMainSpread = (options?: RunMainOptions) =>
        runMain(root, { ...options, logLevel: "debug" });
      void wrapRunCommand;
      void wrapRunMain;
      void wrapRunMainSpread;
    };
    void checkTypes;
  });
});

describe("public context API", () => {
  it("exports getContext, withContext, and HackshContext from both hacksh and hacksh/context", () => {
    expectTypeOf<HackshContext>().toEqualTypeOf<SubpathHackshContext>();
    expectTypeOf(getContext).toEqualTypeOf<() => HackshContext>();
    expectTypeOf(getSubpathContext).toEqualTypeOf<() => HackshContext>();
    expectTypeOf(withContext).toEqualTypeOf(withSubpathContext);
    expectTypeOf(getContext().logger).toEqualTypeOf<Logger>();
    expectTypeOf(getContext().signal).toEqualTypeOf<AbortSignal>();
    expectTypeOf(getContext().exec).toEqualTypeOf<Exec>();
    expectTypeOf(withContext({ logger: getContext().logger }, () => 42)).toEqualTypeOf<number>();
    expectTypeOf(withContext({}, async () => "ok")).toEqualTypeOf<Promise<string>>();

    // @ts-expect-error internal store helpers are not exported on hacksh/context
    type InternalHelper = typeof import("./context.ts").runWithInvocationContext;
    expectTypeOf<InternalHelper>().toBeAny();
  });
});

describe("public compatibility contracts", () => {
  it("pins public union discriminants and omits schemaVersion from structured contracts", () => {
    type KeysOfUnion<T> = T extends unknown ? keyof T : never;

    expectTypeOf<PrintEvent["type"]>().toEqualTypeOf<
      | "raw"
      | "notice"
      | "task"
      | "usage"
      | "version"
      | "error"
      | "log"
      | "prompt"
      | "wait"
      | "output"
      | "exec"
      | "exec-output"
    >();
    expectTypeOf<DetailHackshErrorKind>().toEqualTypeOf<
      "error" | "usage" | "validation" | "config" | "exec" | "exit" | "prompt" | "stdin" | "pipe"
    >();
    expectTypeOf<HackshErrorSummaryKind>().toEqualTypeOf<
      | "error"
      | "usage"
      | "validation"
      | "config"
      | "exec"
      | "exit"
      | "prompt"
      | "stdin"
      | "pipe"
      | "thrown"
      | "unexpected"
    >();
    expectTypeOf<UsageErrorReason>().toEqualTypeOf<
      "unknown-command" | "missing-command" | "invalid-arguments" | "invalid-environment"
    >();
    expectTypeOf<ValidationIssueReason>().toEqualTypeOf<
      | "missing-value"
      | "unexpected-value"
      | "invalid-boolean"
      | "unexpected-argument"
      | "missing-argument"
      | "invalid-value"
      | "invalid-json"
      | "duplicate-option"
    >();
    expectTypeOf<ConfigErrorReason>().toEqualTypeOf<"read" | "parse" | "invalid-shape">();
    expectTypeOf<PromptErrorReason>().toEqualTypeOf<
      | "non-interactive"
      | "cancelled"
      | "aborted"
      | "eof"
      | "overlapping"
      | "invalid-options"
      | "input-error"
      | "printer-error"
    >();
    expectTypeOf<StdinErrorReason>().toEqualTypeOf<
      | "tty"
      | "empty"
      | "invalid-json"
      | "invalid-value"
      | "consumed"
      | "overlapping"
      | "aborted"
      | "input-error"
    >();
    expectTypeOf<PipeErrorReason>().toEqualTypeOf<
      | "invalid-value"
      | "not-serializable"
      | "duplicate"
      | "missing"
      | "closed"
      | "disconnected"
      | "write-error"
    >();
    expectTypeOf<ExecFailureReason>().toEqualTypeOf<
      | "exit-code"
      | "signal"
      | "spawn"
      | "timeout"
      | "aborted"
      | "output-limit"
      | "non-interactive"
      | "overlapping"
    >();
    expectTypeOf<ExitCodeCategory>().toEqualTypeOf<
      "usage" | "stdin" | "pipe" | "error" | "unexpected"
    >();

    expectTypeOf<Extract<KeysOfUnion<PrintEvent>, "schemaVersion">>().toEqualTypeOf<never>();
    expectTypeOf<
      Extract<KeysOfUnion<HackshErrorSummary>, "schemaVersion">
    >().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof UsageSummary, "schemaVersion">>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof CommandTreeNode, "schemaVersion">>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof LogRecord, "schemaVersion">>().toEqualTypeOf<never>();
  });

  it("preserves default exit codes and structured event shapes", async () => {
    const cli = defineCommand({
      name: "compat-cli",
      version: "1.2.3",
      args: z.object({
        flag: z.boolean().default(false),
        count: z.coerce.number().int().optional(),
      }),
      subCommands: {
        fail: defineCommand({
          run() {
            throw new HackshError("domain failure");
          },
        }),
        exit: defineCommand({
          run() {
            throw new HackshError("custom exit", { kind: "exit", exitCode: 7 });
          },
        }),
        "stdin-tty": defineCommand({
          run() {
            throw new HackshError("stdin is a tty", { kind: "stdin", reason: "tty" });
          },
        }),
        "stdin-empty": defineCommand({
          run() {
            throw new HackshError("stdin is empty", { kind: "stdin", reason: "empty" });
          },
        }),
        "pipe-fail": defineCommand({
          run() {
            throw new HackshError("pipe missing", { kind: "pipe", reason: "missing" });
          },
        }),
        "prompt-cancel": defineCommand({
          run() {
            throw new HackshError("prompt cancelled", {
              kind: "prompt",
              reason: "cancelled",
              prompt: { kind: "confirm", message: "Continue?" },
            });
          },
        }),
      },
      run({ args, logger, output }) {
        logger.info("Running with {flag}", { flag: args.flag });
        output.json({ flag: args.flag, count: args.count ?? null });
      },
    });

    const ok = await runTestCommand(cli, ["--flag", "--count", "2"]);
    expect(ok.exitCode).toBe(0);
    const logEvent = ok.events.find((event) => event.type === "log");
    expect(logEvent?.type).toBe("log");
    const jsonEvent = ok.events.find((event) => event.type === "output" && event.kind === "json");
    expect(jsonEvent).toEqual({
      type: "output",
      kind: "json",
      data: { flag: true, count: 2 },
    });

    const usageSummary = summarizeUsage(cli);
    expect(usageSummary.name).toBe("compat-cli");
    const tree = describeCommandTree(cli);
    expect(tree.name).toBe("compat-cli");

    const invalid = await runTestCommand(cli, ["--count", "nope"]);
    expect(invalid.exitCode).toBe(2);
    expect(invalid.error?.detail.kind).toBe("validation");

    const unknown = await runTestCommand(cli, ["missing-subcommand"]);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.error?.detail.kind).toBe("usage");

    const domain = await runTestCommand(cli, ["fail"]);
    expect(domain.exitCode).toBe(1);
    expect(domain.error?.detail.kind).toBe("error");

    const customExit = await runTestCommand(cli, ["exit"]);
    expect(customExit.exitCode).toBe(7);
    expect(customExit.error?.detail.kind).toBe("exit");

    const stdinTty = await runTestCommand(cli, ["stdin-tty"]);
    expect(stdinTty.exitCode).toBe(2);
    expect(stdinTty.error?.detail.kind).toBe("stdin");

    const stdinEmpty = await runTestCommand(cli, ["stdin-empty"]);
    expect(stdinEmpty.exitCode).toBe(1);
    expect(stdinEmpty.error?.detail.kind).toBe("stdin");

    const pipeFail = await runTestCommand(cli, ["pipe-fail"]);
    expect(pipeFail.exitCode).toBe(1);
    expect(pipeFail.error?.detail.kind).toBe("pipe");

    const promptCancel = await runTestCommand(cli, ["prompt-cancel"]);
    expect(promptCancel.exitCode).toBe(130);
    expect(promptCancel.error?.detail.kind).toBe("prompt");
  });
});

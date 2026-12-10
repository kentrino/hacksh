export function consumerSource(zodSpecifier, miniSpecifier, packageSpecifier) {
  return `
import { existsSync } from "node:fs";
import { z } from ${JSON.stringify(zodSpecifier)};
import * as mini from ${JSON.stringify(miniSpecifier)};
import {
  runMain,
  defineCommand,
  parseArgs,
  renderUsage,
  showUsage,
  HackshError,
  HackshValidationError,
} from ${JSON.stringify(packageSpecifier)};
import { createPrettyPrinter, resolveTerminalMode } from ${JSON.stringify(packageSpecifier + "/printer")};
class AppError extends HackshError {}
async function verifyPhaseTwo(label, phaseCommand) {
  const usage = renderUsage(phaseCommand);
  for (const expected of [
    "<MODE>",
    "[INPUT...]",
    "Execution mode (Choices: fast, safe)",
    "--format=<FORMAT>",
    "Output format (Choices: json, yaml)",
    "Input files (Choices: txt, md)",
    "--[no-]enabled  Enable feature (Default: true)",
  ]) {
    if (!usage.includes(expected)) throw new Error(label + " help omitted " + expected + "\\n" + usage);
  }
  const { args: parsed } = await parseArgs(phaseCommand, [
    "fast",
    "txt",
    "md",
    "--format=json",
    "--enabled=false",
  ]);
  if (
    parsed.positionals.join(",") !== "fast,txt,md" ||
    parsed.format !== "json" ||
    parsed.enabled !== false
  ) {
    throw new Error(label + " combined phase 2 parse failed: " + JSON.stringify(parsed));
  }
  const { args: explicitTrue } = await parseArgs(phaseCommand, ["safe", "--enabled=true"]);
  if (explicitTrue.enabled !== true || explicitTrue.positionals.join(",") !== "safe") {
    throw new Error(label + " explicit true or empty variadic failed");
  }
  for (const token of ["--enabled=maybe", "--no-enabled=false"]) {
    const error = await parseArgs(phaseCommand, ["safe", token]).catch((caught) => caught);
    if (!(error instanceof HackshValidationError) || !error.message.includes(token.split("=")[0])) {
      throw new Error(label + " boolean error missing for " + token + ": " + String(error));
    }
  }
}
const phaseCommand = defineCommand({
  args: z.object({
    positionals: z.tuple(
      [z.enum(["fast", "safe"]).meta({ title: "MODE", description: "Execution mode" })],
      z.enum(["txt", "md"]).meta({ title: "INPUT", description: "Input files" }),
    ),
    enabled: z.boolean().default(true).meta({ description: "Enable feature" }),
    format: z.enum(["json", "yaml"]).optional().meta({ description: "Output format", valueName: "FORMAT" }),
  }),
});
const miniPhaseCommand = defineCommand({
  args: mini.object({
    positionals: mini.tuple(
      [mini.enum(["fast", "safe"]).check(mini.meta({ description: "Execution mode" }), mini.meta({ title: "MODE" }))],
      mini.enum(["txt", "md"]).check(mini.meta({ description: "Input files" }), mini.meta({ title: "INPUT" })),
    ),
    enabled: mini._default(mini.boolean(), true).check(mini.meta({ description: "Enable feature" })),
    format: mini.optional(mini.enum(["json", "yaml"])).check(mini.meta({ description: "Output format", valueName: "FORMAT" })),
  }),
});
await verifyPhaseTwo("zod", phaseCommand);
await verifyPhaseTwo("zod/mini", miniPhaseCommand);
function hiddenCommand(flavor, args) {
  return defineCommand({
    hidden: true,
    description: "Internal " + flavor + " command",
    args,
    run({ command, args: parsed }) {
      console.log(JSON.stringify({ flavor, command: command.name, args: parsed }));
    },
  });
}
const zodHidden = hiddenCommand(
  "zod",
  z.object({
    mode: z.enum(["fast", "safe"]).meta({ description: "Execution mode", valueName: "MODE" }),
    enabled: z.boolean().default(true).meta({ description: "Enable feature" }),
  }),
);
const miniHidden = hiddenCommand(
  "zod/mini",
  mini.object({
    mode: mini.enum(["fast", "safe"]).check(mini.meta({ description: "Execution mode", valueName: "MODE" })),
    enabled: mini._default(mini.boolean(), true).check(mini.meta({ description: "Enable feature" })),
  }),
);
const runtimeScript = (code, ...args) =>
  typeof Deno === "undefined" ? ["-e", code, ...args] : ["eval", code, ...args];
const echoArguments =
  "console.log(JSON.stringify(typeof Deno === 'undefined' ? process.argv.slice(1) : Deno.args))";
const exitThree = "typeof Deno === 'undefined' ? process.exit(3) : Deno.exit(3)";
const legacyCommand = defineCommand({
  allowUnknownArgs: true,
  args: z.object({
    enabled: z.boolean().default(true),
    repo: z.string().optional().meta({ alias: ["R", "Q"] }),
    positionals: z.array(z.string().transform((value) => value.toUpperCase())),
  }),
  run({ command, args, rawArgs }) {
    console.log(JSON.stringify({ command: command.name, args, rawArgs }));
  },
});
function terminalCommand(flavor, args) {
  return defineCommand({
    description: "Exercise installed terminal output with " + flavor,
    args,
    run({ args: parsed, logger }) {
      if (parsed.target === "explode") {
        throw Object.assign(new AppError("runtime exploded", { cause: new Error("runtime cause") }), {
          code: "E_RUNTIME",
        });
      }
      const log = logger.with({ flavor, target: parsed.target });
      log.trace("trace {target}");
      log.debug("debug {target}");
      log.info("info {target}");
      log.step("step {target}");
      log.success("success {target}");
      log.warn("warning {target}");
      log.error("error {target}");
      log.fatal("fatal {target}");
    },
  });
}
const command = defineCommand({
  name: "packed-consumer",
  version: "1.2.3",
  subCommands: {
    visible: defineCommand({ ...legacyCommand, description: "Public command" }),
    "zod-hidden": zodHidden,
    "mini-hidden": miniHidden,
    "terminal-zod": terminalCommand(
      "zod",
      z.object({
        target: z.string(),
        json: z.boolean().default(false),
        output: z.string().optional(),
        logFormat: z.string().optional(),
      }),
    ),
    "terminal-mini": terminalCommand(
      "zod/mini",
      mini.object({
        target: mini.string(),
        json: mini._default(mini.boolean(), false),
        output: mini.optional(mini.string()),
        logFormat: mini.optional(mini.string()),
      }),
    ),
    prompt: defineCommand({
      async run({ prompt }) {
        await prompt.select({
          message: "Environment",
          options: [{ value: "staging" }, { value: "production" }],
          initialValue: "staging",
        });
      },
    }),
    exec: defineCommand({
      hidden: true,
      async run({ exec }) {
        const echoed = await exec(
          process.execPath,
          runtimeScript(echoArguments, "with space", "$HOME", ";|*", 'quo"te', ""),
        );
        const failed = await exec(process.execPath, runtimeScript(exitThree), { reject: false });
        console.log(JSON.stringify({
          echoed: JSON.parse(echoed.stdout),
          status: failed.status,
          reason: failed.reason,
          exitCode: failed.exitCode,
        }));
      },
    }),
    "exec-fail": defineCommand({
      hidden: true,
      async run({ exec }) {
        await exec(process.execPath, runtimeScript(exitThree));
      },
    }),
    "exec-show": defineCommand({
      hidden: true,
      async run({ exec }) {
        await exec(process.execPath, runtimeScript("console.log('captured-marker')"));
      },
    }),
    "exec-quiet": defineCommand({
      hidden: true,
      async run({ exec }) {
        await exec(process.execPath, runtimeScript("console.log('quiet-marker')"), {
          display: false,
        });
      },
    }),
    "exec-redact": defineCommand({
      hidden: true,
      async run({ exec }) {
        await exec(process.execPath, runtimeScript("void 0", "super-secret-value"), {
          redact: ["super-secret-value"],
        });
      },
    }),
    "exec-inherit": defineCommand({
      hidden: true,
      async run({ exec }) {
        await exec(process.execPath, runtimeScript("console.log('INHERITED-OUT')"), {
          stdout: "inherit",
        });
      },
    }),
    "exec-interactive": defineCommand({
      hidden: true,
      async run({ exec }) {
        await exec(process.execPath, runtimeScript("console.log(['CHILD','RAN'].join('-'))"), {
          interactive: true,
        });
      },
    }),
    "exec-dry-run": defineCommand({
      hidden: true,
      async run({ exec }) {
        const readState =
          "typeof Deno === 'undefined' ? (process.stdout.write('state'), process.exit(2)) : (console.log('state'), Deno.exit(2))";
        const writeTarget =
          "typeof Deno === 'undefined' ? require('node:fs').writeFileSync('dry-run-target', 'changed') : Deno.writeTextFileSync('dry-run-target', 'changed')";
        const fetched = await exec(process.execPath, runtimeScript(readState), { reject: false });
        if (fetched.status !== "failed") {
          console.log(JSON.stringify({ branch: "fetched", fetched }));
          return;
        }
        const skipped = await exec(process.execPath, runtimeScript(writeTarget), {
          dryRun: true,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
          interactive: true,
        });
        const changed = typeof Deno === "undefined" && existsSync("dry-run-target");
        console.log(JSON.stringify({
          branch: "skip",
          fetchReason: fetched.reason,
          fetchExit: fetched.reason === "exit-code" ? fetched.exitCode : null,
          fetchStdout: fetched.stdout,
          skipped,
          changed,
        }));
      },
    }),
  },
});
const miniCommand = defineCommand({
  args: mini.object({
    value: mini._default(mini.string(), "mini"),
    positionals: mini.optional(mini.array(mini.string())),
  }),
});
const { args: miniArgs } = await parseArgs(miniCommand, ["one", "two"]);
if (miniArgs.value !== "mini" || miniArgs.positionals?.join(",") !== "one,two") {
  throw new Error("zod/mini variadic parseArgs failed");
}
const usage = renderUsage(legacyCommand);
const writes = [];
await showUsage(legacyCommand, {
  printer: { async print(event) { if (event.type === "usage") writes.push(event.text); } },
});
if (writes.length !== 1 || writes[0] !== usage) throw new Error("usage APIs diverged");
const main = (argv = process.argv.slice(2)) => runMain(command, { argv });
if (process.argv.slice(2)[0] === "__standalone-help__") {
  const { color } = resolveTerminalMode({ stdoutIsTTY: false, stderrIsTTY: false });
  await showUsage(command, { printer: createPrettyPrinter({ color }) });
} else if (process.argv.slice(2)[0] === "__custom-printer__") {
  const events = [];
  await runMain(defineCommand({
    name: "packed-consumer",
    run({ logger, output }) {
      logger.info("noted");
      output.json({ ok: true });
    },
  }), {
    argv: [],
    env: { CI: "1" },
    printer: {
      print(event) {
        if (event.type === "log") events.push("log:" + event.record.message);
        else if (event.type === "output" && event.kind === "json") events.push("json:" + JSON.stringify(event.data));
        else events.push(event.type);
      },
    },
  });
  console.log(events.join(","));
} else if (process.argv.slice(2)[0] === "__unexpected-error__") {
  const unexpected = new TypeError("unexpected consumer bug");
  try {
    await runMain(defineCommand({ name: "packed-consumer", run() { throw unexpected; } }), {
      argv: [],
      onError() { console.error("UNEXPECTED_ON_ERROR"); },
    });
  } catch (error) {
    if (error !== unexpected) throw new Error("unexpected rejection was replaced", { cause: error });
    throw error;
  }
  throw new Error("unexpected rejection was swallowed");
} else await main();
`;
}

export function testingConsumerSource(packageSpecifier) {
  return `
import { z } from ${JSON.stringify(packageSpecifier === "hacksh" ? "zod" : "npm:zod@4")};
import { defineCommand, HackshValidationError } from ${JSON.stringify(packageSpecifier)};
import { createStubExec, createStubPrompter, runTestCommand } from ${JSON.stringify(packageSpecifier + "/testing")};

const deploy = defineCommand({
  name: "deploy",
  async run({ prompt, exec, output }) {
    const confirmed = await prompt.confirm({ message: "Deploy?" });
    if (!confirmed) return 1;
    const built = await exec("make", ["build"]);
    output.println(built.stdout);
  },
});
const prompt = createStubPrompter([{ kind: "confirm", value: true }]);
const exec = createStubExec(() => ({ stdout: "built\\n" }));
const result = await runTestCommand(deploy, [], { prompt, exec });
if (result.exitCode !== 0 || result.error) {
  throw new Error("testing command failed: " + JSON.stringify({ exitCode: result.exitCode, events: result.events }));
}
const output = result.events.find((event) => event.type === "output");
if (!output || output.kind !== "text" || output.text !== "built\\n") {
  throw new Error("testing output mismatch: " + JSON.stringify(result.events));
}
if (exec.calls.length !== 1 || exec.calls[0].file !== "make" || exec.calls[0].args.join(" ") !== "build") {
  throw new Error("testing exec call mismatch: " + JSON.stringify(exec.calls));
}
if (prompt.calls.length !== 1 || prompt.calls[0].kind !== "confirm") {
  throw new Error("testing prompt call mismatch: " + JSON.stringify(prompt.calls));
}

const hidden = defineCommand({
  name: "hidden",
  async run({ exec: runExec }) {
    try {
      await runExec("git", ["status"]);
      return 0;
    } catch {
      return 0;
    }
  },
});
const leaked = await runTestCommand(hidden, []).then(
  () => "resolved",
  (error) => error,
);
if (!(leaked instanceof Error) || !String(leaked.message).includes("git status")) {
  throw new Error("caught unexpected exec was hidden: " + String(leaked));
}

const invalid = await runTestCommand(
  defineCommand({
    name: "invalid",
    args: z.object({ name: z.string() }),
    run() {},
  }),
  [],
);
if (invalid.exitCode !== 2 || !(invalid.error instanceof HackshValidationError)) {
  throw new Error("testing validation was not reported: " + invalid.exitCode);
}
console.log("testing-consumer-ok");
`;
}

export function typeConsumerSource() {
  return `
import { z } from "zod";
import * as mini from "zod/mini";
import { defineCommandWith } from "hacksh";
import {
  createStubExec,
  createStubPrompter,
  runTestCommand,
  type StubExec,
  type StubPromptAnswer,
  type TestCommandResult,
} from "hacksh/testing";
import {
  runMain,
  defineCommand,
  explainCommand,
  HackshConfigError,
  HackshError,
  HackshExecError,
  HackshPromptError,
  HackshStdinError,
  HackshUsageError,
  HackshValidationError,
  parseArgs,
  renderUsage,
  runCommand,
  showUsage,
  summarizeUsage,
  type AutocompleteOptions,
  type CommandDef,
  type Exec,
  type ExecCommand,
  type ExecFailure,
  type ExecFailureReason,
  type ExecOptions,
  type ExecResult,
  type ExecReturn,
  type ExecSkipped,
  type ExecSuccess,
  type HackshConfigErrorOptions,
  type HackshExecErrorOptions,
  type HackshPromptErrorOptions,
  type PromptErrorReason,
  type HackshStdinErrorOptions,
  type HackshUsageErrorOptions,
  type HackshValidationErrorOptions,
  type LogDestination,
  type LogLevel,
  type ParseArgsResult,
  type RawArgs,
  type StdinIssueSummary,
  type UsageErrorRoute,
  type UsageSummary,
  type ValidationIssue,
} from "hacksh";
import {
  createPrettyPrinter,
  resolveTerminalMode,
  type ExecPrintEvent,
  type HackshErrorSummary,
  type PrintEvent,
  type Printer,
  type ResolveTerminalModeOptions,
  type TerminalMode,
  type UsagePrintEvent,
} from "hacksh/printer";
// @ts-expect-error OutputOptions is not exported from the main entry point
import type { OutputOptions } from "hacksh";
// @ts-expect-error OutputOptions is not exported from the printer entry point
import type { OutputOptions as PrinterOutputOptions } from "hacksh/printer";
// @ts-expect-error ValidationIssue belongs to the main entry point
import type { ValidationIssue as PrinterValidationIssue } from "hacksh/printer";
// @ts-expect-error StdinIssueSummary belongs to the main entry point
import type { StdinIssueSummary as PrinterStdinIssueSummary } from "hacksh/printer";
// @ts-expect-error HackshErrorSummary belongs to the printer entry point
import type { HackshErrorSummary as MainErrorSummary } from "hacksh";
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const errorConstructorContracts: [
  Equal<ConstructorParameters<typeof HackshConfigError>, [string, HackshConfigErrorOptions]>,
  Equal<ConstructorParameters<typeof HackshExecError>, [string, HackshExecErrorOptions]>,
  Equal<ConstructorParameters<typeof HackshPromptError>, [string, HackshPromptErrorOptions]>,
  Equal<ConstructorParameters<typeof HackshStdinError>, [string, HackshStdinErrorOptions]>,
  Equal<ConstructorParameters<typeof HackshUsageError>, [string, HackshUsageErrorOptions?]>,
  Equal<ConstructorParameters<typeof HackshValidationError>, [string, HackshValidationErrorOptions]>,
] = [true, true, true, true, true, true];
void errorConstructorContracts;
const routeContracts: [
  Equal<Pick<HackshUsageError, "route">, { readonly route?: UsageErrorRoute }>,
  Equal<Pick<Extract<HackshErrorSummary, { kind: "usage" }>, "route">, { readonly route?: UsageErrorRoute }>,
] = [true, true];
void routeContracts;
type ExplainedIssue = Awaited<ReturnType<typeof explainCommand>>["issues"][number];
const validationContracts: [
  Equal<ValidationIssue, ExplainedIssue>,
  Equal<HackshValidationError["issues"], readonly ValidationIssue[]>,
  Equal<Extract<HackshErrorSummary, { kind: "validation" }>["issues"], readonly ValidationIssue[]>,
  Equal<Extract<HackshErrorSummary, { kind: "stdin" }>["issues"], readonly StdinIssueSummary[] | undefined>,
  Equal<StdinIssueSummary, {
    readonly message: string;
    readonly path?: readonly (string | number)[];
    readonly code?: string;
  }>,
] = [true, true, true, true, true];
// @ts-expect-error a validation issue must supply a reason
const missingReason: ValidationIssue = { arg: "<MODE>", message: "Invalid mode" };
void [validationContracts, missingReason];
const schema = z.object({
  positionals: z.tuple([z.enum(["fast", "safe"]).meta({ title: "MODE" })], z.string()),
  count: z.coerce.number(),
  label: z.string().default("ok"),
  enabled: z.boolean().default(true),
  format: z.enum(["json", "yaml"]).optional().meta({ alias: "f", valueName: "FORMAT" }),
});
const command = defineCommand({
  name: "packed-consumer",
  args: schema,
  run({ command, args, rawArgs, renderUsage }) {
    const same: CommandDef<typeof schema> = command;
    const help: string = renderUsage();
    const channels: RawArgs = rawArgs;
    const channelShape: { argv: string[]; unknown: string[]; passthrough: string[] } = channels;
    void channelShape;
    void channels;
    const output: {
      positionals: ["fast" | "safe", ...string[]];
      count: number;
      label: string;
      enabled: boolean;
      format?: "json" | "yaml";
    } = args;
    void [same, help, output];
  },
});
const commandResult: Promise<number> = runCommand(command, ["fast", "--count", "2"]);
class AppError extends HackshError {
  readonly detail = "application failure";
}
const appError: HackshError = new AppError("failed", { cause: new Error("cause") });
const numeric = defineCommand({ name: "numeric", run: () => 42 });
const numericExecution = runCommand(numeric, []);
const numericResult: Promise<number> = numericExecution;
const numericExact: Equal<typeof numericExecution, typeof numericResult> = true;
const asyncLeaf = defineCommand({ async run() { return 7; } });
const failure = defineCommand({ name: "failure", run(): never { throw appError; } });
const routed = defineCommand({
  name: "packed-consumer",
  run: () => 0,
  subCommands: {
    group: defineCommand({ subCommands: { numeric, "async-leaf": asyncLeaf, failure } }),
  },
});
const routedExecution = runCommand(routed, []);
const routedResult: Promise<number> = routedExecution;
const routedExact: Equal<typeof routedExecution, typeof routedResult> = true;
const voidExecution = runCommand(defineCommand({ name: "packed-consumer", run() {} }), []);
const voidResult: Promise<number> = voidExecution;
const voidExact: Equal<typeof voidExecution, typeof voidResult> = true;
const asyncVoidExecution = runCommand(defineCommand({ name: "packed-consumer", async run() {} }), []);
const asyncVoidResult: Promise<number> = asyncVoidExecution;
const asyncVoidExact: Equal<typeof asyncVoidExecution, typeof asyncVoidResult> = true;
const typedCommand: CommandDef<typeof schema> = {
  args: schema,
  run: ({ args }) => args.count,
};
const asyncTypedCommand: CommandDef<typeof schema> = {
  args: schema,
  run: async ({ args }) => args.count,
};
const typedRoot: CommandDef<typeof schema, { numeric: typeof numeric }> = {
  args: schema,
  subCommands: { numeric },
};
// @ts-expect-error handlers cannot return application objects
defineCommand({ run: () => ({ status: "complete" }) });
// @ts-expect-error handlers cannot return strings
defineCommand({ run: () => "complete" });
// @ts-expect-error asynchronous handlers cannot return application objects
defineCommand({ async run() { return { status: "complete" }; } });
// @ts-expect-error asynchronous handlers cannot return strings
defineCommand({ async run() { return "complete"; } });
const reported: Promise<void> = runMain(failure, {
  onError(error) {
    const expected: HackshError = error;
    if (expected instanceof AppError) {
      const detail: string = expected.detail;
      void detail;
    }
  },
});
const reportedExitCode: Promise<number> = runCommand(failure, [], {
  onError(error) {
    const expected: HackshError = error;
    void expected;
  },
});
void [
  commandResult, numericResult, routedResult, voidResult, asyncVoidResult,
  numericExact, routedExact, voidExact, asyncVoidExact, typedCommand, asyncTypedCommand, typedRoot, reported,
  reportedExitCode,
];
const parsed: Promise<ParseArgsResult<typeof schema>> = parseArgs(command, [
  "fast",
  "--count",
  "2",
  "one",
]);
const rendered: string = renderUsage(command);
const summarized: UsageSummary = summarizeUsage(command);
const sharedUsage: Equal<UsagePrintEvent["usage"], UsageSummary> = true;
const shown: Promise<void> = showUsage(command, { printer: createPrettyPrinter({ color: false, symbols: "unicode" }) });
const logLevel: LogLevel = "info";
const log: LogDestination = { file: "consumer.log" };
const main: (argv?: string[]) => Promise<void> = (argv = []) =>
  runMain(command, { argv, log, logLevel });
const miniSchema = mini.object({
  positionals: mini.tuple([mini.enum(["fast", "safe"])], mini.string()),
  enabled: mini._default(mini.boolean(), true).check(mini.meta({ alias: "e" })),
});
const miniCommand = defineCommand({
  args: miniSchema,
});
const miniParsed: Promise<{
  args: {
    positionals: ["fast" | "safe", ...string[]];
    enabled: boolean;
  };
  rawArgs: RawArgs;
}> = parseArgs(miniCommand, ["fast", "one"]);
const hiddenSchema = z.object({
  mode: z.enum(["fast", "safe"]),
  enabled: z.boolean().default(true),
});
const hiddenZod = defineCommand({
  hidden: true,
  args: hiddenSchema,
  run({ args }) {
    const output: z.output<typeof hiddenSchema> = args;
    void output;
  },
});
const hiddenMiniSchema = mini.object({
  mode: mini.enum(["fast", "safe"]),
  enabled: mini._default(mini.boolean(), true),
});
const hiddenMini = defineCommand({
  hidden: true,
  args: hiddenMiniSchema,
  run({ args }) {
    const output: { mode: "fast" | "safe"; enabled: boolean } = args;
    void output;
  },
});
const hiddenRoot = defineCommand({
  subCommands: { hiddenZod, hiddenMini },
});
const hiddenMetadata: boolean | undefined = hiddenZod.hidden;
const environmentOptions = [
  { value: "staging", priority: 2, label: "Staging" },
  { value: "production", priority: 1, label: "Production" },
] as const;
const promptCommand = defineCommand({
  name: "packed-consumer",
  async run({ prompt }) {
    const selected = await prompt.select({
      message: "Environment",
      options: [
        { value: "staging", priority: 2 },
        { value: "production", priority: 1 },
      ],
      initialValue: "staging",
      sortBy(item) {
        const valueExact: Equal<typeof item.value, "staging" | "production"> = true;
        const priorityExact: Equal<typeof item.priority, 1 | 2> = true;
        void [valueExact, priorityExact];
        return item.priority;
      },
    });
    const inferred: "staging" | "production" = selected;
    const autocompleteOptions: AutocompleteOptions<(typeof environmentOptions)[number]> = {
      message: "Environment",
      options: environmentOptions,
      placeholder: "Type to filter…",
      sortBy(item) {
        const itemExact: Equal<typeof item, (typeof environmentOptions)[number]> = true;
        void itemExact;
        return item.label;
      },
    };
    const matched = await prompt.autocomplete(autocompleteOptions);
    const inferredMatch: typeof inferred = matched;
    const selectedExact: Equal<typeof selected, "staging" | "production"> = true;
    const matchedExact: Equal<typeof matched, "staging" | "production"> = true;
    void [selectedExact, matchedExact];
    void prompt.select({
      message: "Environment",
      options: [{ value: "staging" }, { value: "production" }],
      // @ts-expect-error initialValue must not widen the inferred option values
      initialValue: "development",
    });
    void inferredMatch;
  },
});
const promptResult: Promise<number> =
  runCommand(promptCommand, []);
const execCommand = defineCommand({
  async run({ exec }) {
    const typedExec: Exec = exec;
    const success: ExecSuccess = await typedExec("node", ["--version"], { cwd: "." });
    const command: ExecCommand = success.command;
    const options: ExecOptions = {
      reject: false,
      timeout: 1_000,
      maxBuffer: 1_024,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      interactive: false,
      display: false,
      redact: ["secret"],
      input: "data",
    };
    const inheritedStdout: ExecSuccess = await typedExec("node", ["--version"], {
      stdout: "inherit",
      stdin: "inherit",
      stderr: "inherit",
    });
    const skipped: ExecSkipped = await typedExec("node", [], { dryRun: true });
    // @ts-expect-error a skipped result has no stdout
    void skipped.stdout;
    // @ts-expect-error a skipped result has no exit code
    void skipped.exitCode;
    const dryRun: boolean = Math.random() > 0.5;
    const branched = await typedExec("node", [], { dryRun, reject: false });
    if (branched.status === "skipped") {
      const skippedCommand: ExecCommand = branched.command;
      void skippedCommand;
    }
    const wide = await exec("node", ["-e", "process.exit(3)"], options);
    if (wide.status === "skipped") {
      // @ts-expect-error a skipped result has no stdout
      void wide.stdout;
      return;
    }
    const result: ExecResult = wide;
    const returned: ExecReturn<{ reject: false }> = result;
    const execEvent: ExecPrintEvent = {
      type: "exec",
      phase: "start",
      command,
      stdio: { stdin: "input", stdout: "pipe", stderr: "inherit" },
      interactive: true,
    };
    const skipEvent: ExecPrintEvent = { ...execEvent, phase: "skip" };
    const printed: PrintEvent = skipEvent;
    // @ts-expect-error input cannot be combined with inherited stdin
    void exec("node", [], { input: "data", stdin: "inherit" });
    const inheritedInput: ExecOptions = { input: "data", stdin: "inherit" };
    void exec("node", [], inheritedInput);
    // @ts-expect-error a misspelled option is rejected next to a valid one
    void exec("node", [], { cwd: ".", rejct: false });
    if (result.status === "failed") {
      const failure: ExecFailure = result;
      const reason: ExecFailureReason = failure.reason;
      if (result.reason === "exit-code") {
        void [command, returned, reason, result.exitCode satisfies number, printed, inheritedStdout];
      }
      if (result.reason === "signal") void (result.signal satisfies string);
      if (result.reason === "spawn") void (result.error satisfies Error);
      if (result.reason === "non-interactive" || result.reason === "overlapping") {
        void (result.stdout satisfies string);
      }
    }
    void (result.stdout satisfies string);
  },
});
const execFailure = (error: unknown): ExecFailure | undefined =>
  error instanceof HackshExecError ? error.result : undefined;
const promptReason: PromptErrorReason = "non-interactive";
const terminalOptions: ResolveTerminalModeOptions = {
  stdinIsTTY: false,
  stdoutIsTTY: true,
  stderrIsTTY: false,
};
const terminalMode: TerminalMode = resolveTerminalMode(terminalOptions);
const pretty: Printer = createPrettyPrinter({
  color: terminalMode.color,
  symbols: "ascii",
  stdout: { write: (_text) => undefined },
  stderr: { write: (_text) => undefined },
});
const testingAnswers: readonly StubPromptAnswer[] = [{ kind: "confirm", value: true }];
const testingExec: StubExec = createStubExec(() => ({ stdout: "ok\\n" }));
const testingPrompt = createStubPrompter(testingAnswers);
const testingCommand = defineCommand({
  name: "packed-consumer",
  async run({ prompt, exec }) {
    const confirmed: boolean = await prompt.confirm({ message: "Go" });
    const ran: ExecSuccess = await exec("tool", []);
    void [confirmed, ran.stdout];
  },
});
const testingResult: Promise<TestCommandResult> = runTestCommand(testingCommand, [], {
  prompt: testingPrompt,
  exec: testingExec,
});
const defineChecked = defineCommandWith<{ id: string }>();
const checked = defineChecked({ name: "packed-consumer", run: ({ data }) => data.id.length });
// @ts-expect-error invocation data is required
void runTestCommand(checked, []);
const checkedResult: Promise<TestCommandResult> = runTestCommand(checked, [], { data: { id: "a" } });
const rootSchema = z.object({ repo: z.string() });
const rootArgsLeaf = defineCommand({
  rootArgs: rootSchema,
  run({ rootArgs }) {
    const repo: string = rootArgs.repo;
    void repo;
  },
});
const rootArgsMid = defineCommand({ subCommands: { leaf: rootArgsLeaf } });
const rootArgsRoot = defineCommand({ name: "packed-consumer", args: rootSchema, subCommands: { mid: rootArgsMid } });
const rootArgsRun: Promise<number> = runCommand(rootArgsRoot, ["mid", "leaf", "--repo", "app"]);
const rootArgsMain: Promise<void> = runMain(rootArgsRoot, { argv: ["mid", "leaf"] });
const rootArgsTest: Promise<TestCommandResult> = runTestCommand(rootArgsRoot, ["mid", "leaf"]);
// @ts-expect-error root args do not include the option this command reads
void runCommand(defineCommand({ name: "packed-consumer", subCommands: { leaf: rootArgsLeaf } }), []);
// @ts-expect-error a command that declares rootArgs is not a root command
void runCommand(defineCommand({ name: "packed-consumer", rootArgs: rootSchema, run() {} }), []);
// @ts-expect-error the root command must define a name
void runMain(defineCommand({ run() {} }));
void [
  parsed,
  rendered,
  summarized,
  sharedUsage,
  shown,
  main,
  miniParsed,
  hiddenRoot,
  hiddenMetadata,
  promptResult,
  promptReason,
  execCommand,
  execFailure,
  pretty,
  testingResult,
  checkedResult,
  rootArgsRun,
  rootArgsMain,
  rootArgsTest,
];
`;
}

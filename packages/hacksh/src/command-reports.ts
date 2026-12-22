import type { Printer } from "@hacksh/plain-printer";
import type { AnyCommandDef } from "./command.ts";
import type { PrinterSelector, ExitCodeOverrides } from "./run.ts";
import type { PreparedOutput } from "./terminal-output.ts";
import { showUsage, type ShowUsageOptions } from "./usage.ts";
import { reportCommandError } from "./command-error.ts";
import { summarizeUnexpectedError, summarizeErrors, type HackshError } from "./errors.ts";
import { filterLogPrinter } from "./log-printer.ts";
import type { UI } from "./ui.ts";

function validateUI(value: unknown) {
  const ui = value as Partial<UI> | null;
  const invalid = (member: string) => {
    throw new TypeError(
      "Option `ui` must implement UI. Check " +
        member +
        " or use plain() or pretty() from hacksh/ui.",
    );
  };
  function methods<T>(
    target: T | undefined | null,
    prefix: string,
    keys: readonly (keyof T & string)[],
  ) {
    for (const key of keys) {
      if (typeof target?.[key] !== "function") invalid(prefix + key);
    }
  }
  methods(ui, "", ["flush", "wait", "task", "notice", "raw", "suspend"]);
  methods(ui?.prompt, "prompt.", [
    "select",
    "multiselect",
    "autocomplete",
    "confirm",
    "password",
    "text",
  ]);
  methods(ui?.output, "output.", ["print", "println", "json"]);
  methods(ui?.logger, "logger.", [
    "trace",
    "debug",
    "info",
    "warn",
    "error",
    "fatal",
    "group",
    "step",
    "success",
    "with",
    "getChild",
  ]);
  const caps = ui?.capabilities;
  if (typeof caps?.rich !== "boolean" || typeof caps.interactive !== "boolean") {
    invalid("capabilities");
  }
  for (const stream of ["stdout", "stderr"] as const) {
    const dest = caps?.[stream];
    if (typeof dest?.isTTY !== "boolean" || typeof dest.color !== "boolean")
      invalid("capabilities." + stream);
  }
}

export type SelectDisplay = (rootArgs: unknown, output: PreparedOutput) => void;
export function selectDisplay(
  options: { ui?: unknown; printer?: unknown; selectPrinter?: unknown } | undefined,
): SelectDisplay | undefined {
  if (options === undefined) return undefined;
  if (options.ui !== undefined) {
    if (options.printer !== undefined || options.selectPrinter !== undefined) {
      throw new TypeError("Option `ui` cannot be combined with `printer` or `selectPrinter`");
    }
    validateUI(options.ui);
  }
  if (options.printer !== undefined && options.selectPrinter !== undefined) {
    throw new TypeError("Options `printer` and `selectPrinter` cannot both be set");
  }
  if (options.selectPrinter !== undefined && typeof options.selectPrinter !== "function") {
    throw new TypeError("Option `selectPrinter` must be a function");
  }
  const select = options.selectPrinter as PrinterSelector<any> | undefined;
  if (!select) return undefined;
  return (rootArgs, output) => {
    const selected = select({ rootArgs, mode: output.mode });
    if (selected !== undefined) output.setPrimaryPrinter?.(selected);
  };
}

export type CommandReports = ReturnType<typeof commandReports>;

export function commandReports(target: Printer, fallback = false) {
  const printer = fallback ? filterLogPrinter(target, "info") : target;
  return {
    version: (version: string) => printer.print({ type: "version", version }),
    usage: (
      root: AnyCommandDef,
      commandPath: readonly string[],
      options?: Pick<ShowUsageOptions, "stream" | "printer">,
    ) => showUsage(root, { commandPath, printer, ...options }),
    error: (error: HackshError, root: AnyCommandDef) => reportCommandError(error, printer, root),
    unexpected: (error: unknown, root: AnyCommandDef, exitCodes: ExitCodeOverrides) =>
      reportUnexpectedError(error, printer, root, exitCodes),
  };
}

function stackText(error: unknown): string {
  try {
    return error instanceof Error ? (error.stack ?? String(error)) : String(error);
  } catch {
    return "[Unserializable thrown value]";
  }
}

/** Report an error that is not a `HackshError` and keep its stack in a debug log record. */
async function reportUnexpectedError(
  error: unknown,
  printer: Printer,
  root: AnyCommandDef,
  exitCodes: ExitCodeOverrides,
): Promise<{ exitCode: number }> {
  await printer.print({ type: "error", error: summarizeUnexpectedError(error) });
  const stack = stackText(error);
  await printer.print({
    type: "log",
    record: {
      level: "debug",
      kind: "message",
      category: root.name === undefined ? [] : [root.name],
      message: stack,
      rawMessage: stack,
      properties: { error: summarizeErrors(error) },
      timestamp: Date.now(),
    },
  });
  return { exitCode: exitCodes.unexpected ?? 1 };
}

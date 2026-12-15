import {
  builtinFlags,
  commandEnvPath,
  describeOptions,
  envEncoding,
  optionEnvNames,
} from "@hacksh/parser";
import {
  assertRootCommandTree,
  resolveCommandPath,
  type AnyCommandDef,
  type RootCommandDef,
} from "./command.ts";
import { summarizeErrors } from "./errors.ts";
import {
  BOOLEAN_SPELLINGS,
  POSITIONALS_KEY,
  readArgInfo,
  readInputShape,
  readPositionals,
  schemaCarriesConstraint,
  schemaShape,
  type ArgsSchema,
  type InputValueType,
} from "@hacksh/schema";
import type {
  Printer,
  PrintStream,
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageCommandSummary,
  UsageOptionSummary,
  UsageSummary,
} from "@hacksh/printer";
import { createPrettyPrinter } from "./printer-api.ts";

export type {
  InputValueType,
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageCommandSummary,
  UsageOptionSummary,
  UsageSummary,
};

function details(
  item: UsageArgumentSummary | UsageOptionSummary,
  compact: boolean,
  envName?: string,
  note?: string,
) {
  const { required, defaultValue, choices } = item;
  const flag = "takesValue" in item && !item.takesValue;
  const candidates = flag && defaultValue === true ? ["true", "false"] : choices;
  const values = compact && candidates?.length ? candidates : undefined;
  const value = flag && defaultValue === true ? "true" : defaultValue;
  const selected = typeof value === "string" && values?.includes(value) ? value : undefined;
  const parts = note ? [note] : [];
  if (choices && !values) parts.push(`Choices: ${choices.join(", ")}`);
  if (required) parts.push("Required");
  const implicitFalse = compact && flag && defaultValue === false;
  if (!implicitFalse && defaultValue !== undefined && selected === undefined)
    parts.push(`Default: ${formatDefault(defaultValue)}`);
  if (envName !== undefined) parts.push(`Env: ${envName}`);
  return { notes: parts, choices: values, selected };
}

function optionNote(
  repeatable: boolean,
  valueType: InputValueType | undefined,
): string | undefined {
  if (repeatable) return "Repeatable";
  if (valueType === "json") return "JSON object";
  return undefined;
}

function defaultField(info: { secret: boolean; defaultValue: unknown }): {
  defaultValue?: unknown;
} {
  if (info.secret || info.defaultValue === undefined) return {};
  return { defaultValue: summarizeErrors(info.defaultValue) };
}

function formatDefault(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value.toString();
  }
  if (value === null) return "null";
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return "[Unserializable]";
  }
}

/**
 * One command and its descendants.
 *
 * `commandPath` is empty at the command passed to `describeCommandTree`.
 * Each child appends its subcommand key, which is also its `name`.
 * Hidden commands stay in `commands` with `hidden: true`.
 * Arguments after `--` are passthrough for every command and are not a field here.
 * `opaque` is true when the args object itself has a check, refinement, or transform.
 * Field-level checks are `opaque` on `arguments` and `options` instead.
 * `options` are this command's own options. The root node's `options` are the root options.
 * `describeCommandTree` does not reject duplicate environment names. `runCommand` checks the path it actually routes.
 */
export interface CommandTreeNode {
  name: string;
  commandPath: readonly string[];
  version?: string;
  description?: string;
  hidden: boolean;
  runnable: boolean;
  allowUnknownArgs: boolean;
  opaque: boolean;
  arguments: readonly UsageArgumentSummary[];
  options: readonly UsageOptionSummary[];
  /** Built-in flags the parser accepts for this command. `--version` appears only on a root with `version`. */
  builtins: readonly UsageBuiltinFlagSummary[];
  commands: readonly CommandTreeNode[];
}

interface DescribedCommand {
  name: string;
  version?: string;
  description?: string;
  hidden: boolean;
  runnable: boolean;
  opaque: boolean;
  arguments: readonly UsageArgumentSummary[];
  options: readonly UsageOptionSummary[];
}

/** The version to display, or `undefined` for none and for `"auto"`. */
function displayVersion(command: AnyCommandDef): string | undefined {
  return command.version === "auto" ? undefined : command.version;
}

function heading(command: AnyCommandDef, name: string | undefined): string | undefined {
  const version = displayVersion(command);
  const identity = name
    ? `${name}${version ? ` v${version}` : ""}`
    : version
      ? `v${version}`
      : undefined;
  if (command.description && identity) return `${command.description} (${identity})`;
  return command.description ?? identity;
}

function inputFields(
  schema: Parameters<typeof readInputShape>[0],
  extraOpaque = false,
): { valueType?: InputValueType; opaque: boolean } {
  const shape = readInputShape(schema);
  return {
    ...(shape.valueType === undefined ? {} : { valueType: shape.valueType }),
    opaque: shape.opaque || extraOpaque,
  };
}

/** Read one command node. `summarizeUsage` and `describeCommandTree` both use this. */
function describeCommand(
  command: AnyCommandDef,
  envPath: readonly string[] | undefined,
  name = command.name ?? "command",
): DescribedCommand {
  const shape = command.args ? schemaShape(command.args) : {};
  const positionals = readPositionals(shape);
  const positionalItems = positionals?.items ?? [];
  const positionalsField = shape[POSITIONALS_KEY];
  const restOpaque =
    positionalsField === undefined ? false : schemaCarriesConstraint(positionalsField);

  const args: UsageArgumentSummary[] = positionalItems.map(({ schema, label }) => {
    const info = readArgInfo(schema);
    return {
      name: label,
      required: info.required,
      variadic: false,
      ...inputFields(schema),
      ...(info.description === undefined ? {} : { description: info.description }),
      ...(info.choices === undefined ? {} : { choices: info.choices }),
      ...defaultField(info),
      secret: info.secret,
    };
  });
  if (positionals?.rest) {
    const info = readArgInfo(positionals.rest.schema);
    args.push({
      name: positionals.rest.label,
      required: false,
      variadic: true,
      ...inputFields(positionals.rest.schema, restOpaque),
      ...(info.description === undefined ? {} : { description: info.description }),
      ...(info.choices === undefined ? {} : { choices: info.choices }),
      ...defaultField(info),
      secret: info.secret,
    });
  }

  const envNames = optionEnvNames(command, envPath);
  const options = describeOptions(command).map((option): UsageOptionSummary => {
    const { key, kebabName: name, aliases, takesValue, form, schema, info } = option;
    const fields = inputFields(schema);
    const valueType = form === "json" ? "json" : fields.valueType;
    const valueName = info.valueName ?? (form === "json" ? "JSON" : name);
    const envName = envNames.get(key);
    return {
      name,
      flags: [...aliases.map((item) => `-${item}`), `--${name}`],
      takesValue,
      negatable: !takesValue,
      ...(takesValue ? { valueName } : {}),
      ...(valueType === undefined ? {} : { valueType }),
      opaque: fields.opaque,
      required: info.required,
      repeatable: form === "repeatable",
      ...(info.description === undefined ? {} : { description: info.description }),
      ...(info.choices === undefined ? {} : { choices: info.choices }),
      ...defaultField(info),
      ...(envName === undefined ? {} : { env: envName }),
      secret: info.secret,
    };
  });

  const version = displayVersion(command);
  return {
    name,
    ...(version === undefined ? {} : { version }),
    ...(command.description === undefined ? {} : { description: command.description }),
    hidden: command.hidden === true,
    runnable: typeof command.run === "function",
    opaque: command.args ? schemaCarriesConstraint(command.args) : false,
    arguments: args,
    options,
  };
}

/** Only the root accepts `--version`, and only when it declares `version`. */
function commandBuiltins(
  root: AnyCommandDef,
  command: AnyCommandDef,
  commandPath: readonly string[],
): readonly UsageBuiltinFlagSummary[] {
  const isRoot = commandPath.length === 0;
  // Root options stay visible below the root, so its aliases claim short flags there too.
  return builtinFlags(command, {
    version: isRoot && command.version !== undefined,
    ancestors: isRoot ? [] : [root],
  });
}

function describeLevel(
  command: AnyCommandDef,
  commandPath: readonly string[],
  root: AnyCommandDef,
  inheritedUnknownArgs = false,
): CommandTreeNode {
  const allowUnknownArgs = command.allowUnknownArgs ?? inheritedUnknownArgs;
  const commands = Object.entries(command.subCommands ?? {}).map(([key, child]) =>
    describeLevel(child, [...commandPath, key], root, allowUnknownArgs),
  );
  const name = commandPath.length > 0 ? commandPath.at(-1) : command.name;
  return {
    ...describeCommand(command, commandEnvPath(root.name, commandPath), name),
    builtins: commandBuiltins(root, command, commandPath),
    allowUnknownArgs,
    commandPath,
    commands,
  };
}

/**
 * Describe `root` and every nested subcommand.
 * The passed command is the root. `commandPath` is `[]`, and environment names are derived from that command.
 * It validates the root tree like `runCommand` and throws `TypeError` for a broken one.
 * This does not call `run`, does not mutate `root`, and does not reject duplicate environment names.
 */
export function describeCommandTree(
  root: RootCommandDef<ArgsSchema, Record<string, any>, any, any>,
): CommandTreeNode {
  assertRootCommandTree(root);
  return describeLevel(root, [], root);
}

export interface UsageOptions {
  /** Subcommand keys relative to the supplied command. An empty path selects that command. */
  readonly commandPath?: readonly string[];
}

/**
 * Build a serializable help summary without retaining command or schema objects.
 * It does not validate the command tree.
 */
export function summarizeUsage(root: AnyCommandDef, options?: UsageOptions): UsageSummary {
  const commandPath = options?.commandPath ?? [];
  const { command, unknownToken } = resolveCommandPath(root, commandPath);
  if (unknownToken === "") throw new TypeError("Command path contains an empty segment");
  if (unknownToken !== undefined) throw new TypeError(`Unknown command \`${unknownToken}\``);
  const name = commandPath.length > 0 ? commandPath.at(-1) : command.name;
  const described = describeCommand(command, commandEnvPath(root.name, commandPath), name);
  const argSyntax = described.arguments.map((argument) =>
    argument.variadic
      ? `[${argument.name}...]`
      : argument.required
        ? `<${argument.name}>`
        : `[${argument.name}]`,
  );
  const hasSubCommands = Boolean(
    command.subCommands && Object.keys(command.subCommands).length > 0,
  );
  const commands = Object.entries(command.subCommands ?? {})
    .filter(([, child]) => !child.hidden)
    .map(([name, child]) => ({
      name,
      ...(child.description === undefined ? {} : { description: child.description }),
    }));
  const title = heading(command, name);
  const invocation = [root.name ?? "command", ...commandPath].join(" ");
  let synopsisTail = "";
  if (argSyntax.length > 0 && hasSubCommands) {
    synopsisTail = ` ${argSyntax.join(" ")} | <COMMAND>`;
  } else if (argSyntax.length > 0) {
    synopsisTail = ` ${argSyntax.join(" ")}`;
  } else if (hasSubCommands) {
    synopsisTail = ` ${command.run ? "[COMMAND]" : "<COMMAND>"}`;
  }
  return {
    name: described.name,
    ...(title === undefined ? {} : { heading: title }),
    ...(described.version === undefined ? {} : { version: described.version }),
    ...(described.description === undefined ? {} : { description: described.description }),
    synopsis: `${invocation} [OPTIONS]${synopsisTail}`,
    arguments: described.arguments,
    options: described.options,
    rootOptions:
      commandPath.length > 0 ? describeCommand(root, commandEnvPath(root.name, [])).options : [],
    commands,
    builtins: commandBuiltins(root, command, commandPath),
  };
}

function envDetail(option: UsageOptionSummary): string | undefined {
  if (option.env === undefined) return undefined;
  const form = option.repeatable ? "repeatable" : option.valueType === "json" ? "json" : "single";
  const encoding = envEncoding(form);
  if (encoding) return `${option.env}=<${encoding.label}>`;
  if (option.takesValue) return option.env;
  return `${option.env}=${BOOLEAN_SPELLINGS.join("|")}`;
}

interface HelpRow {
  label: string;
  description: string | undefined;
  notes: string[];
  choices?: readonly string[];
  selected?: string;
  env?: string;
}

function optionRows(
  compact: boolean,
  options: readonly UsageOptionSummary[],
  builtins: readonly UsageBuiltinFlagSummary[] = [],
): HelpRow[] {
  const rows: HelpRow[] = options.map((option) => {
    const flags = option.flags.map((flag) => {
      if (!flag.startsWith("--")) return flag;
      if (option.takesValue)
        return `${flag}=<${option.valueName}>${option.repeatable ? "..." : ""}`;
      return option.negatable ? `--[no-]${flag.slice(2)}` : flag;
    });
    return {
      label: flags.join(", "),
      description: option.description,
      env: compact ? option.env : undefined,
      ...details(
        option,
        compact,
        compact ? undefined : envDetail(option),
        optionNote(option.repeatable, option.valueType),
      ),
    };
  });
  for (const builtin of builtins)
    rows.push({ label: builtin.flags.join(", "), description: builtin.description, notes: [] });
  return rows;
}

export function usageSections(summary: UsageSummary, compact = false) {
  return [
    {
      title: "ARGUMENTS",
      rows: summary.arguments.map((arg) => ({
        label: arg.name + (arg.variadic ? "..." : ""),
        description: arg.description,
        ...details(arg, compact),
      })),
    },
    { title: "OPTIONS", rows: optionRows(compact, summary.options, summary.builtins) },
    { title: "ROOT OPTIONS", rows: optionRows(compact, summary.rootOptions) },
    {
      title: "COMMANDS",
      rows: summary.commands.map((cmd) => ({
        label: cmd.name,
        description: cmd.description,
        notes: [],
      })),
    },
  ].filter((section) => section.rows.length);
}

function formatUsage(summary: UsageSummary): string {
  const lines: string[] = [];
  if (summary.heading) lines.push(summary.heading, "");
  lines.push(`USAGE ${summary.synopsis}`);
  for (const { title, rows } of usageSections(summary)) {
    lines.push("", title, "");
    for (const row of rows) {
      const body = [row.description, ...row.notes.map((note) => `(${note})`)]
        .filter(Boolean)
        .join(" ");
      lines.push(`  ${row.label}  ${body}`.trimEnd());
    }
  }
  return lines.join("\n");
}

export interface ShowUsageOptions extends UsageOptions {
  /** Defaults to the built-in pretty printer on process stdout and stderr. */
  printer?: Printer;
  stream?: PrintStream;
}

/** Generate usage text without writing to stdout or stderr. It does not validate the command tree. */
export function renderUsage(command: AnyCommandDef, options?: UsageOptions): string {
  return formatUsage(summarizeUsage(command, options));
}

/**
 * Generate a usage event and await its printer.
 * Omit `printer` to print with `createPrettyPrinter()`.
 * It does not validate the command tree, so it accepts a partial tree.
 */
export async function showUsage(command: AnyCommandDef, options?: ShowUsageOptions): Promise<void> {
  const usage = summarizeUsage(command, options);
  const text = formatUsage(usage);
  const printer = options?.printer ?? createPrettyPrinter();
  return printer.print({
    type: "usage",
    usage,
    text,
    stream: options?.stream ?? "stdout",
  });
}

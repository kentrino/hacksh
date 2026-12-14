import {
  assertRootCommandTree,
  resolveCommandPath,
  type AnyCommandDef,
  type RootCommandDef,
} from "./command.ts";
import { commandEnvPath, envEncoding, optionEnvNames } from "./environment.ts";
import { summarizeErrors } from "./errors.ts";
import { aliasList, BOOLEAN_SPELLINGS, kebabCase } from "./options.ts";
import { builtinFlags } from "./parser.ts";
import { createPrettyPrinter } from "./pretty.ts";
import type { Printer, PrintStream } from "./printer.ts";
import {
  namedOptionForm,
  POSITIONALS_KEY,
  readArgInfo,
  readInputShape,
  readPositionals,
  schemaCarriesConstraint,
  schemaShape,
  type ArgsSchema,
  type InputValueType,
} from "./schema.ts";

export type { InputValueType };

function details(
  description: string | undefined,
  required: boolean,
  defaultValue: unknown,
  choices: readonly string[] | undefined,
  envName?: string,
  note?: string,
): string {
  const parts = [description, note];
  if (choices) parts.push(`(Choices: ${choices.join(", ")})`);
  if (required) parts.push("(Required)");
  if (defaultValue !== undefined) parts.push(`(Default: ${formatDefault(defaultValue)})`);
  if (envName !== undefined) parts.push(`(Env: ${envName})`);
  return parts.filter(Boolean).join(" ");
}

function optionNote(
  repeatable: boolean,
  valueType: InputValueType | undefined,
): string | undefined {
  if (repeatable) return "(Repeatable)";
  if (valueType === "json") return "(JSON object)";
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

export interface UsageArgumentSummary {
  name: string;
  required: boolean;
  variadic: boolean;
  /** CLI input hint after unwrapping optional, default, prefault, nullable, readonly, and pipe input. */
  valueType?: InputValueType;
  /** True when the schema adds a check, refinement, or transform that the other fields do not express. */
  opaque: boolean;
  description?: string;
  choices?: readonly string[];
  defaultValue?: unknown;
  secret: boolean;
}

export interface UsageOptionSummary {
  name: string;
  flags: readonly string[];
  takesValue: boolean;
  /** Whether the long flag also accepts a `--no-` prefixed form. */
  negatable: boolean;
  valueName?: string;
  /** CLI input hint after unwrapping optional, default, prefault, nullable, readonly, and pipe input. */
  valueType?: InputValueType;
  /** True when the schema adds a check, refinement, or transform that the other fields do not express. */
  opaque: boolean;
  required: boolean;
  /** True when each occurrence adds a scalar array element. Omission leaves the key absent. */
  repeatable: boolean;
  description?: string;
  choices?: readonly string[];
  defaultValue?: unknown;
  env?: string;
  secret: boolean;
}

/** A flag the parser handles itself instead of passing it to the command. */
export interface UsageBuiltinFlagSummary {
  name: "help" | "version";
  /** Flags the parser accepts, short form first. `-h` / `-v` are omitted when a user option claims that alias. */
  flags: readonly string[];
  description: string;
}

export interface UsageCommandSummary {
  name: string;
  description?: string;
}

/** A schema-free description of the useful help metadata for a command. */
export interface UsageSummary {
  name: string;
  heading?: string;
  version?: string;
  description?: string;
  synopsis: string;
  arguments: readonly UsageArgumentSummary[];
  options: readonly UsageOptionSummary[];
  /**
   * Named options of the root command.
   * Empty when `commandPath` is omitted or empty.
   * `describeCommandTree` does not copy this field.
   */
  rootOptions: readonly UsageOptionSummary[];
  commands: readonly UsageCommandSummary[];
  /** Built-in flags the parser accepts for this command, such as `--help`. */
  builtins: readonly UsageBuiltinFlagSummary[];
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
  const options = Object.entries(shape)
    .filter(([key]) => key !== POSITIONALS_KEY)
    .map(([key, schema]): UsageOptionSummary => {
      const info = readArgInfo(schema);
      const aliases =
        info.alias === undefined ? [] : aliasList(info.alias).map((item) => `-${item}`);
      const name = kebabCase(key);
      const form = namedOptionForm(schema);
      const fields = inputFields(schema);
      const valueType = form && (form === "json" ? "json" : fields.valueType);
      const valueName = info.valueName ?? (form === "json" ? "JSON" : name);
      const envName = envNames.get(key);
      return {
        name,
        flags: [...aliases, `--${name}`],
        takesValue: info.takesValue,
        negatable: !info.takesValue,
        ...(info.takesValue ? { valueName } : {}),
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

function appendOptions(
  lines: string[],
  title: string,
  options: readonly UsageOptionSummary[],
  builtins: readonly UsageBuiltinFlagSummary[] = [],
): void {
  if (options.length === 0 && builtins.length === 0) return;
  lines.push("", title, "");
  for (const option of options) {
    const flags = option.flags.map((flag) => {
      if (!flag.startsWith("--")) return flag;
      if (option.takesValue) {
        return `${flag}=<${option.valueName}>${option.repeatable ? "..." : ""}`;
      }
      if (option.negatable) return `--[no-]${flag.slice(2)}`;
      return flag;
    });
    const note = optionNote(option.repeatable, option.valueType);
    lines.push(
      `  ${flags.join(", ")}  ${details(option.description, option.required, option.defaultValue, option.choices, envDetail(option), note)}`.trimEnd(),
    );
  }
  for (const builtin of builtins) {
    lines.push(`  ${builtin.flags.join(", ")}  ${builtin.description}`);
  }
}

function formatUsage(summary: UsageSummary): string {
  const lines: string[] = [];
  if (summary.heading) lines.push(summary.heading, "");
  lines.push(`USAGE ${summary.synopsis}`);

  if (summary.arguments.length > 0) {
    lines.push("", "ARGUMENTS", "");
    for (const argument of summary.arguments) {
      lines.push(
        `  ${argument.name}${argument.variadic ? "..." : ""}  ${details(argument.description, argument.required, argument.defaultValue, argument.choices)}`.trimEnd(),
      );
    }
  }

  appendOptions(lines, "OPTIONS", summary.options, summary.builtins);
  appendOptions(lines, "ROOT OPTIONS", summary.rootOptions);

  if (summary.commands.length > 0) {
    lines.push("", "COMMANDS", "");
    for (const command of summary.commands) {
      lines.push(`  ${command.name}  ${command.description ?? ""}`.trimEnd());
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

import { summarizeErrors } from "@hacksh/errors";
import { builtinFlags, describeOptions, optionEnvNames, type CommandSpec } from "@hacksh/parser";
import {
  POSITIONALS_KEY,
  readArgInfo,
  readInputShape,
  readPositionals,
  schemaCarriesConstraint,
  schemaShape,
  type ArgsSchema,
  type InputValueType,
} from "@hacksh/schema";

/** Only the presence of a handler affects the command synopsis. */
export interface HelpCommand extends CommandSpec<ArgsSchema, Record<string, HelpCommand>> {
  run?: unknown;
}

function defaultField(info: { secret: boolean; defaultValue: unknown }): {
  defaultValue?: unknown;
} {
  if (info.secret || info.defaultValue === undefined) return {};
  return { defaultValue: summarizeErrors(info.defaultValue) };
}

/** The version to display, or `undefined` for none and for `"auto"`. */
export function displayVersion(command: HelpCommand): string | undefined {
  return command.version === "auto" ? undefined : command.version;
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
export function describeCommand(
  command: HelpCommand,
  envPath: readonly string[] | undefined,
  name = command.name ?? "command",
) {
  const shape = command.args ? schemaShape(command.args) : {};
  const positionals = readPositionals(shape);
  const positionalItems = positionals?.items ?? [];
  const positionalsField = shape[POSITIONALS_KEY];
  const restOpaque =
    positionalsField === undefined ? false : schemaCarriesConstraint(positionalsField);

  function describeArgument(
    { schema, label }: (typeof positionalItems)[number],
    variadic: boolean,
  ) {
    const info = readArgInfo(schema);
    return {
      name: label,
      required: !variadic && info.required,
      variadic,
      ...inputFields(schema, variadic && restOpaque),
      ...(info.description === undefined ? {} : { description: info.description }),
      ...(info.choices === undefined ? {} : { choices: info.choices }),
      ...defaultField(info),
      secret: info.secret,
    };
  }
  const args = positionalItems.map((item) => describeArgument(item, false));
  if (positionals?.rest) args.push(describeArgument(positionals.rest, true));

  const envNames = optionEnvNames(command, envPath);
  const options = describeOptions(command).map((option) => {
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
export function commandBuiltins(
  root: HelpCommand,
  command: HelpCommand,
  commandPath: readonly string[],
) {
  const isRoot = commandPath.length === 0;
  // Root options stay visible below the root, so its aliases claim short flags there too.
  return builtinFlags(command, {
    version: isRoot && command.version !== undefined,
    ancestors: isRoot ? [] : [root],
  });
}

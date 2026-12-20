import { globalRegistry, safeParse, safeParseAsync, type $ZodType } from "zod/v4/core";
import { formatInlineHelp } from "@hacksh/help";
import { describeOptions, type ArgLayerResolution, type ResolvedField } from "@hacksh/parser";
import type { Prompter } from "@hacksh/runtime";
import {
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaShape,
  type ArgInfo,
} from "@hacksh/schema";
import type { AnyCommandDef } from "./command.ts";
import type { CommandRoute } from "./route.ts";
import type { PreparedOutput } from "./terminal-output.ts";

type ZodDef = Record<string, unknown> & { type: string };

type PromptFieldKind =
  | { readonly kind: "text" }
  | { readonly kind: "number" }
  | { readonly kind: "boolean" }
  | { readonly kind: "password" }
  | { readonly kind: "enum"; readonly choices: readonly string[] }
  | { readonly kind: "unsupported" };

interface PromptItem {
  readonly id: string;
  readonly target:
    | { readonly kind: "option"; readonly key: string; readonly kebabName: string }
    | { readonly kind: "positional"; readonly index: number; readonly label: string };
  readonly title: string;
  readonly displayLabel: string;
  readonly description: string | undefined;
  readonly schema: $ZodType;
  readonly required: boolean;
  readonly resolved: boolean;
  readonly currentValue: unknown;
  readonly secret: boolean;
  readonly promptKind: PromptFieldKind;
}

export type AutoPromptArgsResult =
  | { readonly kind: "fallback" }
  | { readonly kind: "none" }
  | {
      readonly kind: "collected";
      readonly argv: string[];
      readonly positionalOverrides: ReadonlyMap<number, string>;
    };

export function isAutoPromptEligible(output: PreparedOutput, autoPrompt: boolean): boolean {
  return autoPrompt && output.interactive && output.stdout.isTTY === true;
}

export async function pickSubcommand(
  root: AnyCommandDef,
  resolved: CommandRoute,
  prompter: Prompter,
): Promise<string> {
  const entries = Object.entries(resolved.command.subCommands ?? {}).filter(
    ([, child]) => child.hidden !== true,
  );
  const options = entries.map(([key, child]) => ({
    value: key,
    label: key,
    ...(child.description === undefined ? {} : { hint: child.description }),
    details: formatInlineHelp(root, [...resolved.commandPath, key]),
  }));
  return await prompter.select({
    message: "Select a subcommand",
    options,
  });
}

function definition(schema: $ZodType): ZodDef {
  return schema._zod.def as ZodDef;
}

function innerSchema(def: ZodDef): $ZodType | undefined {
  switch (def.type) {
    case "optional":
    case "nonoptional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
      return def.innerType as $ZodType;
    case "pipe":
      return def.in as $ZodType;
    default:
      return undefined;
  }
}

function isHiddenSchema(schema: $ZodType): boolean {
  let current: $ZodType | undefined = schema;
  while (current) {
    const meta = globalRegistry.get(current) as { hidden?: unknown } | undefined;
    if (meta?.hidden === true) return true;
    current = innerSchema(definition(current));
  }
  return false;
}

function unwrapBase(schema: $ZodType): $ZodType {
  let current = schema;
  for (;;) {
    const inner = innerSchema(definition(current));
    if (!inner) return current;
    current = inner;
  }
}

function unionStringLiteralChoices(options: readonly $ZodType[]): readonly string[] | undefined {
  if (options.length === 0) return undefined;
  const choices: string[] = [];
  for (const option of options) {
    const def = definition(unwrapBase(option));
    if (def.type !== "literal" || !Array.isArray(def.values) || def.values.length === 0) {
      return undefined;
    }
    for (const value of def.values) {
      if (typeof value !== "string") return undefined;
      choices.push(value);
    }
  }
  return choices;
}

function classifySchema(schema: $ZodType, info: ArgInfo, hasPassword: boolean): PromptFieldKind {
  if (isHiddenSchema(schema)) return { kind: "unsupported" };
  const base = unwrapBase(schema);
  const def = definition(base);

  if (
    def.type === "array" ||
    def.type === "object" ||
    def.type === "record" ||
    def.type === "tuple" ||
    def.type === "map" ||
    def.type === "set"
  ) {
    return { kind: "unsupported" };
  }

  if (info.secret) {
    if (def.type === "string" && hasPassword) return { kind: "password" };
    return { kind: "unsupported" };
  }

  if (def.type === "union") {
    const options = Array.isArray(def.options) ? (def.options as readonly $ZodType[]) : [];
    const choices = unionStringLiteralChoices(options);
    return choices && choices.length > 0 ? { kind: "enum", choices } : { kind: "unsupported" };
  }

  if (def.type === "enum") {
    return info.choices && info.choices.length > 0
      ? { kind: "enum", choices: info.choices }
      : { kind: "unsupported" };
  }

  if (def.type === "string") return { kind: "text" };
  if (def.type === "number") return { kind: "number" };
  if (def.type === "boolean") return { kind: "boolean" };

  return { kind: "unsupported" };
}

function hasLayerIssues(layers: ArgLayerResolution): boolean {
  return (
    layers.tokenizerIssues.length > 0 ||
    layers.structuralIssues.length > 0 ||
    layers.unexpectedIssues.length > 0 ||
    layers.environmentIssues.length > 0
  );
}

function fieldCurrentValue(field: ResolvedField | undefined): {
  readonly resolved: boolean;
  readonly value: unknown;
} {
  const top = field?.candidates[0];
  if (top && top.hasValue) {
    return { resolved: true, value: top.value };
  }
  return { resolved: false, value: undefined };
}

function formatCurrentValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value === null) return "null";
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function makeValidator(
  schema: $ZodType,
  options: { readonly isNumber: boolean; readonly secret: boolean },
): (value: string) => string | undefined {
  return (value: string) => {
    if (options.isNumber && value.trim() === "") {
      return "Expected a number";
    }
    try {
      const result = safeParse(schema, value);
      if (result.success) return undefined;
      const rawMessage = result.error.issues[0]?.message ?? "Invalid value";
      if (options.secret && value.length > 0 && rawMessage.includes(value)) {
        return "Invalid value";
      }
      return rawMessage;
    } catch {
      return undefined;
    }
  };
}

async function promptForValue(item: PromptItem, prompter: Prompter): Promise<string | boolean> {
  switch (item.promptKind.kind) {
    case "text":
      return await prompter.text({
        message: item.title,
        validate: makeValidator(item.schema, { isNumber: false, secret: false }),
      });
    case "number":
      return await prompter.text({
        message: item.title,
        validate: makeValidator(item.schema, { isNumber: true, secret: false }),
      });
    case "password": {
      const validate = makeValidator(item.schema, { isNumber: false, secret: true });
      let message = item.title;
      for (;;) {
        const value = await prompter.password({ message });
        const error = validate(value);
        if (error === undefined) return value;
        message = `${item.title} (${error})`;
      }
    }
    case "enum":
      return await prompter.select({
        message: item.title,
        options: item.promptKind.choices.map((choice) => ({ value: choice })),
      });
    case "boolean":
      return await prompter.confirm({
        message: item.title,
      });
    case "unsupported":
      throw new TypeError(`Cannot prompt unsupported argument ${item.displayLabel}`);
  }
}

function recordAnswer(
  item: PromptItem,
  answer: string | boolean,
  argv: string[],
  positionalOverrides: Map<number, string>,
): void {
  if (item.target.kind === "positional") {
    positionalOverrides.set(item.target.index, String(answer));
    return;
  }
  if (typeof answer === "boolean") {
    argv.push(answer ? `--${item.target.kebabName}` : `--no-${item.target.kebabName}`);
  } else {
    argv.push(`--${item.target.kebabName}=${answer}`);
  }
}

/**
 * Interactively collect unresolved required arguments and optionally override optional arguments.
 * Returns `"fallback"` when existing values are invalid or an unresolved required argument cannot
 * be prompted, so normal argument validation reports the error instead.
 */
export async function promptMissingArgs(
  command: AnyCommandDef,
  layers: ArgLayerResolution,
  prompter: Prompter,
): Promise<AutoPromptArgsResult> {
  if (!command.args) return { kind: "none" };
  if (hasLayerIssues(layers)) return { kind: "fallback" };

  const shape = schemaShape(command.args);
  const positionals = readPositionals(shape);

  // If any already-resolved value (from env or config) is invalid, fall back to normal validation.
  for (const [key, fieldSchema] of Object.entries(shape)) {
    if (key === POSITIONALS_KEY) {
      if (positionals?.rest && positionals.items.length === 0) {
        const emptyCheck = await safeParseAsync(fieldSchema, []);
        if (!emptyCheck.success) return { kind: "fallback" };
      }
      continue;
    }
    if (Object.hasOwn(layers.input, key)) {
      const check = await safeParseAsync(fieldSchema, layers.input[key]);
      if (!check.success) return { kind: "fallback" };
    }
  }

  const hasPassword = typeof (prompter as Partial<Prompter>).password === "function";
  const optionsByKey = new Map(describeOptions(command).map((option) => [option.key, option]));
  const optionFieldsByKey = new Map(
    layers.fields.filter((field) => field.kind === "option").map((field) => [field.key, field]),
  );
  const positionalFields = layers.fields.filter((field) => field.kind === "argument");

  const items: PromptItem[] = [];
  for (const [key] of Object.entries(shape)) {
    if (key === POSITIONALS_KEY) {
      if (!positionals) continue;
      for (let index = 0; index < positionals.items.length; index += 1) {
        const positional = positionals.items[index]!;
        const info = readArgInfo(positional.schema);
        const current = fieldCurrentValue(positionalFields[index]);
        items.push({
          id: `pos:${index}`,
          target: { kind: "positional", index, label: positional.label },
          title: info.title ?? positional.label,
          displayLabel: `<${positional.label}>`,
          description: info.description,
          schema: positional.schema,
          required: info.required,
          resolved: current.resolved,
          currentValue: current.value,
          secret: info.secret,
          promptKind: classifySchema(positional.schema, info, hasPassword),
        });
      }
      continue;
    }

    const option = optionsByKey.get(key);
    if (!option) continue;
    const current = fieldCurrentValue(optionFieldsByKey.get(key));
    items.push({
      id: `opt:${key}`,
      target: { kind: "option", key, kebabName: option.kebabName },
      title: option.info.title ?? option.kebabName,
      displayLabel: `--${option.kebabName}`,
      description: option.info.description,
      schema: option.schema,
      required: option.info.required,
      resolved: current.resolved,
      currentValue: current.value,
      secret: option.info.secret,
      promptKind: classifySchema(option.schema, option.info, hasPassword),
    });
  }

  const missingRequired: PromptItem[] = [];
  const optionalCandidates: PromptItem[] = [];

  for (const item of items) {
    if (item.required && !item.resolved) {
      if (item.promptKind.kind === "unsupported") {
        return { kind: "fallback" };
      }
      missingRequired.push(item);
    } else if (!item.required && item.promptKind.kind !== "unsupported") {
      optionalCandidates.push(item);
    }
  }

  if (missingRequired.length === 0 && optionalCandidates.length === 0) {
    return { kind: "none" };
  }

  const argv: string[] = [];
  const positionalOverrides = new Map<number, string>();

  for (const item of missingRequired) {
    const answer = await promptForValue(item, prompter);
    recordAnswer(item, answer, argv, positionalOverrides);
  }

  if (optionalCandidates.length > 0) {
    const initialValues = optionalCandidates
      .filter((item) => item.promptKind.kind === "boolean" && item.currentValue === true)
      .map((item) => item.id);
    const initialSet = new Set(initialValues);

    const msOptions = optionalCandidates.map((item) => {
      const valueTag =
        !item.secret && item.currentValue !== undefined
          ? `(${formatCurrentValue(item.currentValue)})`
          : undefined;
      const hintParts = [item.description, valueTag].filter(
        (part): part is string => part !== undefined && part.length > 0,
      );
      const hint = hintParts.length > 0 ? hintParts.join("  ") : undefined;
      return {
        value: item.id,
        label: item.displayLabel,
        ...(hint === undefined ? {} : { hint }),
      };
    });

    const selected = await prompter.multiselect({
      message: "Configure options",
      options: msOptions,
      initialValues,
    });
    const selectedSet = new Set<string>(selected);

    for (const item of optionalCandidates) {
      if (item.promptKind.kind === "boolean") {
        const wasChecked = initialSet.has(item.id);
        const isChecked = selectedSet.has(item.id);
        if (wasChecked !== isChecked) {
          recordAnswer(item, isChecked, argv, positionalOverrides);
        }
      } else if (selectedSet.has(item.id)) {
        const answer = await promptForValue(item, prompter);
        recordAnswer(item, answer, argv, positionalOverrides);
      }
    }
  }

  return { kind: "collected", argv, positionalOverrides };
}

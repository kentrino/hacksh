import { envEncoding } from "@hacksh/parser";
import { BOOLEAN_SPELLINGS } from "@hacksh/schema";
import type {
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageOptionSummary,
  UsageSummary,
  UsageValueType,
} from "@hacksh/plain-printer";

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
  valueType: UsageValueType | undefined,
): string | undefined {
  if (repeatable) return "Repeatable";
  if (valueType === "json") return "JSON object";
  return undefined;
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

interface HelpRow {
  label: string;
  description: string | undefined;
  notes: string[];
  choices?: readonly string[];
  selected?: string;
  env?: string;
}

function envLabel(option: UsageOptionSummary): string | undefined {
  if (option.env === undefined) return undefined;
  const form = option.repeatable ? "repeatable" : option.valueType === "json" ? "json" : "single";
  const encoding = envEncoding(form);
  if (encoding) return `${option.env}=<${encoding.label}>`;
  if (option.takesValue) return option.env;
  return `${option.env}=${BOOLEAN_SPELLINGS.join("|")}`;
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
        compact ? undefined : envLabel(option),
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
        label:
          cmd.aliases && cmd.aliases.length > 0
            ? `${cmd.name} (${cmd.aliases.join(", ")})`
            : cmd.name,
        description: cmd.description,
        notes: [],
      })),
    },
  ].filter((section) => section.rows.length);
}

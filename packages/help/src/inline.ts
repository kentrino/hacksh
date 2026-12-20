import type { UsageOptionSummary } from "@hacksh/plain-printer";
import type { HelpCommand } from "./describe.ts";
import { summarizeUsage } from "./summary.ts";

function exampleOptionValue(option: UsageOptionSummary): string {
  const placeholder = `<${option.valueName ?? option.name}>`;
  if (option.secret) return placeholder;
  if (option.choices && option.choices.length > 0) return option.choices[0]!;
  return placeholder;
}

function formatExample(invocation: string, summary: ReturnType<typeof summarizeUsage>): string {
  const parts = [invocation];
  for (const arg of summary.arguments) {
    if (arg.required) {
      parts.push(arg.variadic ? `<${arg.name}...>` : `<${arg.name}>`);
    }
  }
  const requiredOptions = summary.options.filter((option) => option.required);
  for (const option of requiredOptions) {
    if (option.takesValue) {
      parts.push(`--${option.name}`, exampleOptionValue(option));
    } else {
      parts.push(`--${option.name}`);
    }
  }
  const optionalFlag = summary.options.find(
    (option) => !option.required && !option.takesValue && !option.secret,
  );
  if (optionalFlag) {
    parts.push(`--${optionalFlag.name}`);
  } else if (parts.length === 1) {
    const firstOptional = summary.options.find((option) => !option.required && !option.secret);
    if (firstOptional) {
      parts.push(`--${firstOptional.name}`, exampleOptionValue(firstOptional));
    } else if (summary.arguments.length > 0) {
      const firstArg = summary.arguments[0]!;
      parts.push(firstArg.variadic ? `<${firstArg.name}...>` : `<${firstArg.name}>`);
    } else if (summary.commands.length > 0) {
      parts.push(summary.commands[0]!.name);
    }
  }
  return parts.join(" ");
}

/**
 * Format compact inline help lines for a subcommand in the interactive subcommand picker.
 * Never includes values of `secret: true` fields.
 */
export function formatInlineHelp(
  root: HelpCommand,
  commandPath: readonly string[],
): readonly string[] {
  const summary = summarizeUsage(root, { commandPath });
  const invocation = [root.name ?? "command", ...commandPath].join(" ");
  const lines = [`Example   ${formatExample(invocation, summary)}`];

  const rows: { readonly label: string; readonly description: string | undefined }[] = [];
  for (const arg of summary.arguments) {
    const label = arg.variadic
      ? `<${arg.name}...>`
      : arg.required
        ? `<${arg.name}>`
        : `[${arg.name}]`;
    rows.push({ label, description: arg.description });
  }
  for (const option of summary.options) {
    const label = option.takesValue
      ? `--${option.name} <${option.valueName ?? option.name}>`
      : `--${option.name}`;
    rows.push({ label, description: option.description });
  }
  if (rows.length === 0) {
    for (const child of summary.commands) {
      rows.push({ label: child.name, description: child.description });
    }
  }

  if (rows.length > 0) {
    const width = Math.max(...rows.map((row) => row.label.length));
    for (const row of rows) {
      lines.push(
        row.description ? `  ${row.label.padEnd(width)}  ${row.description}` : `  ${row.label}`,
      );
    }
  }

  return lines;
}

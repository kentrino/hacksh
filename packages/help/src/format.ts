import type { UsageSummary } from "@hacksh/plain-printer";
import { usageSections } from "./sections.ts";
import type { HelpCommand } from "./describe.ts";
import { summarizeUsage, type UsageOptions } from "./summary.ts";

export function formatUsage(summary: UsageSummary): string {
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

/** Generate usage text without writing to stdout or stderr. It does not validate the command tree. */
export function renderUsage(command: HelpCommand, options?: UsageOptions): string {
  return formatUsage(summarizeUsage(command, options));
}

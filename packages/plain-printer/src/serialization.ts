export { normalizeJson } from "@hacksh/shared";
import type { ExecCommand } from "./printer.ts";

function formatArgument(value: string): string {
  return value === "" || /[\s"'\\$`;|&<>*?()[\]{}~#!]/.test(value) ? JSON.stringify(value) : value;
}

export function formatExecCommand(command: Pick<ExecCommand, "file" | "args">): string {
  return [command.file, ...command.args].map(formatArgument).join(" ");
}

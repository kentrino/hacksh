import type { output } from "zod/v4/core";
import {
  assertUniqueConfigKeys,
  assertUniqueEnvNames,
  commandEnvPath,
  formatValidationIssues,
  settleCommandArgs,
  tokenizeCommandArgs,
  type LoadedConfig,
  type ParseArgsOptions,
  type ParseArgsResult,
  type ParsedCommand,
  type TokenizedCommandArgs,
  type ValidationIssue,
} from "@hacksh/parser";
import type { ArgsSchema } from "@hacksh/schema";
import type { AnyCommandDef, CommandDef } from "./command.ts";
import { HackshError, setUsageCommand } from "./errors.ts";

export type { ParseArgsOptions, ParseArgsResult, ParsedCommand };

function invalidArguments(
  command: AnyCommandDef,
  issues: readonly ValidationIssue[],
  commandPath: readonly string[] | undefined,
): HackshError {
  return setUsageCommand(
    new HackshError(formatValidationIssues(issues), {
      kind: "validation",
      reason: "invalid-arguments",
      issues,
      ...(commandPath === undefined ? {} : { route: { commandPath } }),
    }),
    command,
  );
}

export async function parseCommandArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  rawArgs: readonly string[],
  tokenized: TokenizedCommandArgs = tokenizeCommandArgs(command, rawArgs),
  env?: Readonly<Record<string, string | undefined>>,
  envPath?: readonly string[],
  commandPath?: readonly string[],
  config?: LoadedConfig,
  allowUnknownArgs?: boolean,
  includePositionals = true,
): Promise<ParsedCommand<S>> {
  const settled = await settleCommandArgs(
    command,
    tokenized,
    env,
    envPath,
    config,
    allowUnknownArgs,
    includePositionals,
  );
  if (settled.issues.length > 0) throw invalidArguments(command, settled.issues, commandPath);
  return {
    args: settled.args as output<S>,
    passthrough: settled.passthrough,
    extraArgs: settled.extraArgs,
  };
}

export async function parseArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  argv: readonly string[],
  options?: ParseArgsOptions,
): Promise<ParseArgsResult<S>> {
  const envPath = commandEnvPath(command.name, []);
  if (options?.env !== undefined) {
    assertUniqueEnvNames([{ command, path: envPath }], { reserveRuntimeEnv: false });
  }
  if (options?.config !== undefined) assertUniqueConfigKeys(command);
  const parsed = await parseCommandArgs(
    command,
    argv,
    tokenizeCommandArgs(command, argv),
    options?.env,
    envPath,
    undefined,
    options?.config,
  );
  return {
    args: parsed.args,
    rawArgs: { argv: [...argv], unknown: parsed.extraArgs, passthrough: parsed.passthrough },
  };
}

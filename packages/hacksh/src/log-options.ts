import {
  validateDestination,
  validateLogLevel,
  formatInvalidValue,
  invalidLogLevelMessage,
  parseLogLevel,
  type LogDestination,
  type LogLevel,
} from "@hacksh/logging";
import { runtimeEnvNames } from "@hacksh/parser";
import type { AnyCommandDef } from "./command.ts";
import { HackshError, setUsageCommand } from "./errors.ts";

function readEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  try {
    return env[key];
  } catch {
    return undefined;
  }
}

/** Resolve the primary output log level threshold from options and `<PREFIX>_LOG_LEVEL`. */
export function resolveLogLevel(
  command: AnyCommandDef,
  configured: LogLevel | undefined,
  env: Readonly<Record<string, string | undefined>>,
  envPrefix?: string,
): LogLevel | undefined {
  const validatedConfigured = validateLogLevel(configured, "logLevel");
  if (envPrefix !== undefined) {
    const name = runtimeEnvNames(envPrefix).logLevel;
    const value = readEnvironment(env, name);
    if (value !== undefined && value !== "") {
      const parsed = parseLogLevel(value);
      if (parsed === undefined) {
        const display =
          typeof value === "string" ? JSON.stringify(value) : formatInvalidValue(value);
        throw setUsageCommand(
          new HackshError(invalidLogLevelMessage(name, display), {
            kind: "usage",
            reason: "invalid-environment",
            route: { commandPath: [] },
          }),
          command,
        );
      }
      return parsed;
    }
  }
  return validatedConfigured;
}

/** Validate configured log destinations and append any from `<PREFIX>_LOG_FILE` / `<PREFIX>_LOG_DIR`. */
export function resolveLogDestinations(
  configured: LogDestination | readonly LogDestination[] | undefined,
  env: Readonly<Record<string, string | undefined>>,
  envPrefix?: string,
): LogDestination[] {
  const destinations: LogDestination[] = [];
  if (configured !== undefined) {
    if (Array.isArray(configured)) {
      for (let i = 0; i < configured.length; i += 1) {
        destinations.push(validateDestination(configured[i], i));
      }
    } else {
      destinations.push(validateDestination(configured));
    }
  }

  if (envPrefix !== undefined) {
    const names = runtimeEnvNames(envPrefix);
    const envFile = readEnvironment(env, names.logFile);
    if (envFile !== undefined && envFile.trim() !== "") {
      destinations.push({ file: envFile, append: true, format: "jsonl", level: "trace" });
    }

    const envDir = readEnvironment(env, names.logDir);
    if (envDir !== undefined && envDir.trim() !== "") {
      destinations.push({ dir: envDir, format: "jsonl", level: "trace" });
    }
  }

  return destinations;
}

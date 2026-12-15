import {
  parseLogLevel,
  formatInvalidValue,
  invalidLogLevelMessage,
  type LogLevel,
} from "./logger.ts";
import { validateDestination, type LogDestination } from "./log-file.ts";

export function parseLogLevelOverride(
  value: unknown,
  source: string,
): { level: LogLevel } | { message: string } {
  const level = parseLogLevel(value);
  if (level !== undefined) return { level };
  const display = typeof value === "string" ? JSON.stringify(value) : formatInvalidValue(value);
  return { message: invalidLogLevelMessage(source, display) };
}

export function validateLogDestinations(
  configured: LogDestination | readonly LogDestination[] | undefined,
): LogDestination[] {
  if (configured === undefined) return [];
  if (!Array.isArray(configured)) return [validateDestination(configured)];
  return Array.from(configured, (destination, index) => validateDestination(destination, index));
}

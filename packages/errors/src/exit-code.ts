const EXIT_CODE_MESSAGE = "Exit code must be an integer from 0 to 255";

export function isExitCode(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

export function assertExitCode(value: unknown, message = EXIT_CODE_MESSAGE): number {
  if (!isExitCode(value)) throw new TypeError(message);
  return value;
}

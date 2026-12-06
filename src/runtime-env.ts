const ENV_PREFIX_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export interface RuntimeEnvNames {
  readonly output: string;
  readonly logLevel: string;
  readonly logFile: string;
  readonly logDir: string;
}

export function assertValidEnvPrefix(prefix: unknown): string {
  if (typeof prefix !== "string" || !ENV_PREFIX_PATTERN.test(prefix)) {
    const display = typeof prefix === "string" ? `\`${prefix}\`` : String(prefix);
    throw new TypeError(
      `Invalid envPrefix ${display}; expected uppercase letters, digits, and single internal underscores starting with a letter`,
    );
  }
  return prefix;
}

export function runtimeEnvNames(prefix: string): RuntimeEnvNames {
  assertValidEnvPrefix(prefix);
  return {
    output: `${prefix}_OUTPUT`,
    logLevel: `${prefix}_LOG_LEVEL`,
    logFile: `${prefix}_LOG_FILE`,
    logDir: `${prefix}_LOG_DIR`,
  };
}

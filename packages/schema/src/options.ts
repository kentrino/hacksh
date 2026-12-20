export function kebabCase(value: string): string {
  return value.replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function aliasList(value: string | readonly string[]): readonly string[] {
  return typeof value === "string" ? [value] : value;
}

/** Explicit boolean values accepted on the command line and in environment variables. */
export const BOOLEAN_SPELLINGS = ["true", "false", "1", "0"] as const;

/** `true` for "true"/"1", `false` for "false"/"0", otherwise `undefined`. Exact, lowercase match only. */
export function parseBooleanValue(value: string): boolean | undefined {
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

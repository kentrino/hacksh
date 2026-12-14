import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Read `version` from the nearest `package.json` above the real path of `entry`.
 * Only that one file is read; ancestor `package.json` files are never consulted.
 * Throws `Error` when there is no entry, no `package.json`, or no string `version` in it.
 */
export async function resolvePackageVersion(entry: string | undefined): Promise<string> {
  const start = entry === undefined ? undefined : await realDirectory(entry);
  const fail = (): Error =>
    new Error(
      `Cannot resolve version "auto": no package.json with a string version found from ${start ?? entry ?? "<unknown entry>"}`,
    );
  if (start === undefined) throw fail();
  const text = await nearestPackageJson(start);
  if (text === undefined) throw fail();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw fail();
  }
  const version =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { version?: unknown }).version
      : undefined;
  if (typeof version !== "string") throw fail();
  return version;
}

async function realDirectory(entry: string): Promise<string | undefined> {
  try {
    return dirname(await realpath(entry));
  } catch {
    return undefined;
  }
}

/** Text of the first `package.json` found from `directory` upward, or `undefined`. */
async function nearestPackageJson(directory: string): Promise<string | undefined> {
  for (;;) {
    try {
      return await readFile(join(directory, "package.json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

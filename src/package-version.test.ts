import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { defineCommand, runCommand, runMain } from "./index.ts";
import type { PrintEvent, Printer } from "./printer-api.ts";
import { resolvePackageVersion } from "./package-version.ts";

let root: string;
const originalArgv = process.argv;
const originalExitCode = process.exitCode;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hacksh-version-"));
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "tool", version: "2.3.4" }));
  await mkdir(join(root, "dist", "bin"), { recursive: true });
  await writeFile(join(root, "dist", "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(root, "dist", "bin", "cli.js"), "");
});

afterEach(async () => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
  await rm(root, { recursive: true, force: true });
});

describe("resolvePackageVersion", () => {
  it("reads the nearest package.json that declares a version", async () => {
    await writeFile(join(root, "dist", "package.json"), JSON.stringify({ version: "5.0.0" }));
    await expect(resolvePackageVersion(join(root, "dist", "bin", "cli.js"))).resolves.toBe("5.0.0");
  });

  it("does not continue to an ancestor when the nearest package.json has no version", async () => {
    await expect(resolvePackageVersion(join(root, "dist", "bin", "cli.js"))).rejects.toThrow(
      /^Cannot resolve version "auto": no package\.json with a string version found from /,
    );
  });

  it("rejects a nearest package.json that is not JSON", async () => {
    await writeFile(join(root, "dist", "package.json"), "{");
    await expect(resolvePackageVersion(join(root, "dist", "bin", "cli.js"))).rejects.toThrow(
      "Cannot resolve version",
    );
  });

  it("follows symlinks to the real executable", async () => {
    const bin = join(root, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(root, "node_modules", "package.json"), JSON.stringify({ version: "0" }));
    await writeFile(join(root, "dist", "package.json"), JSON.stringify({ version: "5.0.0" }));
    await symlink(join(root, "dist", "bin", "cli.js"), join(bin, "tool"));
    await expect(resolvePackageVersion(join(bin, "tool"))).resolves.toBe("5.0.0");
  });

  it("throws without a resolvable executable", async () => {
    await expect(resolvePackageVersion(undefined)).rejects.toThrow("Cannot resolve version");
    await expect(resolvePackageVersion(join(root, "missing.js"))).rejects.toThrow(
      "Cannot resolve version",
    );
  });
});

describe("root version", () => {
  function capture(): { events: PrintEvent[]; printer: Printer } {
    const events: PrintEvent[] = [];
    return { events, printer: { print: (event) => void events.push(event) } };
  }

  it("prints the nearest package version with version auto", async () => {
    process.argv = [process.execPath, join(root, "cli.js")];
    await writeFile(join(root, "cli.js"), "");
    const { events, printer } = capture();
    await runMain(defineCommand({ name: "tool", version: "auto" }), {
      argv: ["--version"],
      printer,
    });
    expect(events).toEqual([{ type: "version", version: "2.3.4" }]);
  });

  it("uses version auto in runCommand", async () => {
    process.argv = [process.execPath, join(root, "cli.js")];
    await writeFile(join(root, "cli.js"), "");
    const { events, printer } = capture();
    await runCommand(defineCommand({ name: "tool", version: "auto" }), ["-v"], { printer });
    expect(events).toEqual([{ type: "version", version: "2.3.4" }]);
  });

  it("reports version auto without a nearest version as an unexpected error", async () => {
    process.argv = [process.execPath, join(root, "dist", "bin", "cli.js")];
    const { events, printer } = capture();
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    try {
      await runMain(defineCommand({ name: "tool", version: "auto" }), {
        argv: ["--version"],
        printer,
      });
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
    }
    expect(events[0]).toMatchObject({
      type: "error",
      error: { message: expect.stringContaining('Cannot resolve version "auto"') },
    });
  });

  it("prints the declared version without reading package.json", async () => {
    process.argv = [process.execPath, join(root, "dist", "bin", "cli.js")];
    const { events, printer } = capture();
    await runMain(defineCommand({ name: "tool", version: "9.9.9" }), {
      argv: ["--version"],
      printer,
    });
    expect(events).toEqual([{ type: "version", version: "9.9.9" }]);
  });

  it("omits version auto from help", async () => {
    const { events, printer } = capture();
    await runCommand(defineCommand({ name: "tool", version: "auto" }), ["--help"], { printer });
    expect(events[0]).toMatchObject({ type: "usage" });
    const event = events[0] as Extract<PrintEvent, { type: "usage" }>;
    expect(event.usage.version).toBeUndefined();
    expect(event.text).not.toContain("auto");
    expect(event.text).toContain("-v, --version  Show version");
  });
});

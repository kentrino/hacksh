import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  describeCommandTree,
  summarizeUsage,
  runCommand,
  type CommandTreeNode,
  type HackshError,
  type InputValueType,
  type UsageArgumentSummary,
  type UsageOptionSummary,
} from "./index.ts";
import type { PrintEvent, UsagePrintEvent } from "./printer-api.ts";
import { resolveCommandRoute } from "./run.ts";

/** Run with `onError` and reject with the reported `HackshError`, so assertions can read it. */
async function reported(
  invoke: (onError: (error: HackshError) => void) => Promise<number>,
): Promise<number> {
  let reportedError: HackshError | undefined;
  const exitCode = await invoke((error) => {
    reportedError = error;
  });
  if (reportedError !== undefined) throw reportedError;
  return exitCode;
}

describe("describeCommandTree", () => {
  it("rejects broken root trees with the same TypeError as runCommand", () => {
    const nameless = defineCommand({});
    // @ts-expect-error the root command must define a name
    expect(() => describeCommandTree(nameless)).toThrow(TypeError);

    const withRootArgs = defineCommand({ name: "tool", rootArgs: z.object({ v: z.string() }) });
    // @ts-expect-error the root command cannot define rootArgs
    expect(() => describeCommandTree(withRootArgs)).toThrow(TypeError);

    const child = defineCommand({ args: z.object({ verbose: z.boolean().optional() }) });
    const colliding = defineCommand({
      name: "tool",
      args: z.object({ verbose: z.boolean().optional() }),
      subCommands: { child },
    });
    expect(() => describeCommandTree(colliding)).toThrow(TypeError);
    expect(() => summarizeUsage(colliding)).not.toThrow();
  });

  it("exports the tree and the summary types from the package entry", () => {
    expectTypeOf(describeCommandTree).returns.toEqualTypeOf<CommandTreeNode>();
    expectTypeOf<UsageOptionSummary["opaque"]>().toEqualTypeOf<boolean>();
    expectTypeOf<UsageArgumentSummary["valueType"]>().toEqualTypeOf<InputValueType | undefined>();
    expectTypeOf<UsagePrintEvent["usage"]>().toEqualTypeOf<ReturnType<typeof summarizeUsage>>();
  });

  it("derives nested environment names the same way runtime help does", async () => {
    const run = vi.fn();
    const leaf = defineCommand({
      name: "display-name",
      args: z.object({ maxRetries: z.coerce.number() }),
      run,
    });
    const root = defineCommand({
      name: "tool",
      subCommands: { db: defineCommand({ subCommands: { "run-migrations": leaf } }) },
    });
    const nested = describeCommandTree(root).commands[0]!.commands[0]!;
    expect(nested.commandPath).toEqual(["db", "run-migrations"]);
    expect(nested.name).toBe("run-migrations");
    expect(nested.options[0]).toMatchObject({
      name: "max-retries",
      valueType: "number",
      opaque: false,
      env: "TOOL_DB_RUN_MIGRATIONS_MAX_RETRIES",
    });

    const events: PrintEvent[] = [];
    await runCommand(root, ["db", "run-migrations", "--help"], {
      printer: {
        async print(event) {
          events.push(event);
        },
      },
    });
    expect(run).not.toHaveBeenCalled();
    const usage = events.find((event) => event.type === "usage");
    expect(usage?.type === "usage" ? usage.usage.options : []).toEqual(nested.options);

    const alone = describeCommandTree(leaf);
    expect(alone.commandPath).toEqual([]);
    expect(alone.options[0]?.env).toBe("DISPLAY_NAME_MAX_RETRIES");
    expect(leaf.name).toBe("display-name");
    expect(leaf).not.toHaveProperty("allowUnknownArgs");
  });

  it("does not throw when environment names collide", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        left: z.string().meta({ env: "SHARED" }),
        right: z.string().meta({ env: "SHARED" }),
      }),
      run() {
        return 0;
      },
    });
    expect(describeCommandTree(command).options.map((option) => option.env)).toEqual([
      "SHARED",
      "SHARED",
    ]);
    await expect(runCommand(command, ["--left", "a", "--right", "b"])).rejects.toThrow(TypeError);
  });
});

describe("resolveCommandRoute", () => {
  const run = vi.fn(() => 0);
  const hidden = defineCommand({ hidden: true, run });
  const leaf = defineCommand({
    name: "display-name",
    args: z.object({ maxRetries: z.coerce.number().optional() }),
    run,
  });
  const root = defineCommand({
    name: "tool",
    args: z.object({ verbose: z.boolean().default(false) }),
    subCommands: {
      hidden,
      db: defineCommand({ subCommands: { "run-migrations": leaf } }),
    },
    run,
  });

  it("matches a nested command, keeps passthrough, and does not run it", () => {
    const route = resolveCommandRoute(root, ["--verbose", "db", "run-migrations", "--", "extra"]);
    expect(run).not.toHaveBeenCalled();
    expect(route.command).toBe(leaf);
    expect(route.commandPath).toEqual(["db", "run-migrations"]);
    expect(route.command.name).toBe("display-name");
    expect(leaf).not.toHaveProperty("allowUnknownArgs");
    expect(route.rest).toEqual([]);
    expect(route.unknownToken).toBeUndefined();
    expect(route.tokenized.passthrough).toEqual(["extra"]);
    expect(route.candidates).toEqual([]);
    expect(route.parents.map((parent) => parent.name)).toEqual(["tool", "db"]);
  });

  it("stops on a partial path and lists the next subcommand keys", () => {
    const route = resolveCommandRoute(root, ["db"]);
    expect(route.commandPath).toEqual(["db"]);
    expect(route.rest).toEqual([]);
    expect(route.unknownToken).toBeUndefined();
    expect(route.candidates).toEqual(["run-migrations"]);
    expect(run).not.toHaveBeenCalled();
  });

  it("reports an unknown token and the sibling keys without throwing", async () => {
    const route = resolveCommandRoute(root, ["db", "nope", "more"]);
    expect(route.commandPath).toEqual(["db"]);
    expect(route.unknownToken).toBe("nope");
    expect(route.rest).toEqual(["nope", "more"]);
    expect(route.candidates).toEqual(["run-migrations"]);
    expect(run).not.toHaveBeenCalled();

    const rootRoute = resolveCommandRoute(root, ["missing"]);
    expect(rootRoute.command).toBe(root);
    expect(rootRoute.commandPath).toEqual([]);
    expect(rootRoute.unknownToken).toBe("missing");
    expect(rootRoute.candidates).toEqual(["hidden", "db"]);
    await expect(
      reported((onError) => runCommand(root, ["missing"], { onError })),
    ).rejects.toMatchObject({
      message: "Unknown command `missing`",
      detail: {
        kind: "usage",
        reason: "unknown-command",
        route: { commandPath: [], token: "missing", candidates: ["db"] },
      },
    });
  });

  it("does not route tokens after --", () => {
    const blocked = resolveCommandRoute(root, ["--", "db"]);
    expect(blocked.command).toBe(root);
    expect(blocked.commandPath).toEqual([]);
    expect(blocked.unknownToken).toBeUndefined();
    expect(blocked.tokenized.passthrough).toEqual(["db"]);
    expect(blocked.candidates).toEqual(["hidden", "db"]);

    const nested = resolveCommandRoute(root, ["db", "--", "run-migrations"]);
    expect(nested.commandPath).toEqual(["db"]);
    expect(nested.tokenized.passthrough).toEqual(["run-migrations"]);
    expect(nested.candidates).toEqual(["run-migrations"]);
    expect(run).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  describeCommandTree,
  explainCommand,
  renderUsage,
  runCommand,
  summarizeUsage,
  type HackshError,
  type LoadedConfig,
} from "./index.ts";
import type { PrintEvent } from "./printer-api.ts";

function capturePrinter() {
  const events: PrintEvent[] = [];
  return {
    events,
    printer: {
      async print(event: PrintEvent) {
        events.push(event);
      },
    },
  };
}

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

describe("subcommand aliases", () => {
  it("runs nested aliases with canonical commandPath, env, config, and validation without mutating argv", async () => {
    const received: {
      commandPath: readonly string[];
      args: { registry: string; retries: number; positionals: [string] };
      rawArgs: readonly string[];
      usage: string;
    }[] = [];

    const install = defineCommand({
      alias: ["i", "add"],
      description: "Install a package",
      args: z.object({
        positionals: z.tuple([z.string().meta({ title: "PKG" })]),
        registry: z.string().default("default"),
        retries: z.coerce.number().default(1),
      }),
      run(ctx) {
        received.push({
          commandPath: ctx.commandPath,
          args: ctx.args,
          rawArgs: [...ctx.rawArgs.argv],
          usage: ctx.renderUsage(),
        });
        return 0;
      },
    });

    const root = defineCommand({
      name: "tool",
      alias: "t",
      subCommands: {
        pkg: defineCommand({
          alias: "p",
          subCommands: { install },
        }),
      },
    });

    const config: LoadedConfig = {
      layers: [
        {
          scope: "project",
          file: "/repo/tool.config.json",
          data: { pkg: { install: { registry: "from-config" } } },
        },
      ],
    };
    const env = { TOOL_PKG_INSTALL_RETRIES: "3" };

    const canonicalArgv = ["pkg", "install", "zod"];
    const aliasArgv = ["p", "i", "zod"];
    const secondAliasArgv = ["p", "add", "zod"];

    for (const argv of [canonicalArgv, aliasArgv, secondAliasArgv]) {
      const before = [...argv];
      const code = await runCommand(root, argv, { env, config });
      expect(code).toBe(0);
      expect(argv).toEqual(before);
    }

    expect(received).toHaveLength(3);
    expect(received[1]).toEqual(received[0]);
    expect(received[2]).toEqual(received[0]);
    expect(received[0]).toMatchObject({
      commandPath: ["pkg", "install"],
      args: { positionals: ["zod"], registry: "from-config", retries: 3 },
      rawArgs: ["zod"],
    });
    expect(received[0]?.usage).toContain("USAGE tool pkg install [OPTIONS] <PKG>");
    expect(received[0]?.usage).toContain("Env: TOOL_PKG_INSTALL_RETRIES");

    const explained = await explainCommand(root, ["p", "i", "zod"], { env, config });
    expect(explained.ok).toBe(true);
    expect(explained.commandPath).toEqual(["pkg", "install"]);

    // Invalid argument through alias fails identically to canonical invocation.
    await expect(
      reported((onError) => runCommand(root, ["p", "i", "zod", "--retries", "nope"], { onError })),
    ).rejects.toMatchObject({
      detail: {
        kind: "validation",
        route: { commandPath: ["pkg", "install"] },
      },
    });
  });

  it("renders canonical names for help via alias, unknown child errors, and command tree", async () => {
    const run = vi.fn(() => 0);
    const root = defineCommand({
      name: "tool",
      alias: "ignored-root",
      subCommands: {
        pkg: defineCommand({
          alias: ["p", "packages"],
          description: "Manage packages",
          subCommands: {
            install: defineCommand({
              alias: ["i", "add"],
              description: "Install packages",
              args: z.object({ tag: z.string().optional() }),
              run,
            }),
            secret: defineCommand({
              hidden: true,
              alias: ["s", "sec"],
              description: "Hidden helper",
              run,
            }),
          },
        }),
      },
    });

    // Help invoked via alias uses canonical command path and env names.
    const helpCapture = capturePrinter();
    expect(await runCommand(root, ["p", "i", "--help"], { printer: helpCapture.printer })).toBe(0);
    expect(run).not.toHaveBeenCalled();
    const usageEvent = helpCapture.events.find((event) => event.type === "usage");
    expect(usageEvent?.type).toBe("usage");
    if (usageEvent?.type === "usage") {
      expect(usageEvent.usage.name).toBe("install");
      expect(usageEvent.usage.synopsis).toBe("tool pkg install [OPTIONS]");
      expect(usageEvent.usage.options[0]?.env).toBe("TOOL_PKG_INSTALL_TAG");
    }

    // Parent help formats aliases inline and hides hidden commands & their aliases.
    const parentHelp = renderUsage(root, { commandPath: ["p"] });
    expect(parentHelp).toContain("USAGE tool pkg [OPTIONS] <COMMAND>");
    expect(parentHelp).toContain("  install (i, add)  Install packages");
    expect(parentHelp).not.toContain("secret");
    expect(parentHelp).not.toContain("(s, sec)");

    // Unknown child under an alias reports canonical commandPath and visible canonical candidates only.
    const errorCapture = capturePrinter();
    let caught: HackshError | undefined;
    expect(
      await runCommand(root, ["p", "nope"], {
        printer: errorCapture.printer,
        onError(error) {
          caught = error;
        },
      }),
    ).toBe(2);
    expect(caught).toMatchObject({
      message: "Unknown command `nope`",
      detail: {
        kind: "usage",
        reason: "unknown-command",
        route: {
          commandPath: ["pkg"],
          token: "nope",
          candidates: ["install"],
        },
      },
    });

    // Hidden child runs via alias and shows canonical help, without appearing in visible lists.
    expect(await runCommand(root, ["p", "sec"])).toBe(0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(summarizeUsage(root, { commandPath: ["pkg"] }).commands).toEqual([
      { name: "install", aliases: ["i", "add"], description: "Install packages" },
    ]);

    // Command tree keeps one entry per child, records aliases, and ignores root alias.
    const tree = describeCommandTree(root);
    expect(tree).not.toHaveProperty("aliases");
    expect(tree.commands).toHaveLength(1);
    expect(tree.commands[0]).toMatchObject({
      name: "pkg",
      aliases: ["p", "packages"],
      commandPath: ["pkg"],
    });
    expect(tree.commands[0]?.commands.map((child) => [child.name, child.aliases])).toEqual([
      ["install", ["i", "add"]],
      ["secret", ["s", "sec"]],
    ]);
  });

  it("ignores root alias and matches child aliases on hybrid positional commands", async () => {
    const childRun = vi.fn(() => 0);
    const rootRun = vi.fn(() => 0);
    const root = defineCommand({
      name: "tool",
      alias: "t",
      args: z.object({ positionals: z.tuple([z.string()]) }),
      subCommands: {
        install: defineCommand({ alias: "i", run: childRun }),
      },
      run: rootRun,
    });

    expect(await runCommand(root, ["i"])).toBe(0);
    expect(childRun).toHaveBeenCalledTimes(1);
    expect(rootRun).not.toHaveBeenCalled();

    // Root alias falls through to root positional, not a subcommand.
    expect(await runCommand(root, ["t"])).toBe(0);
    expect(rootRun).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid aliases, self-duplicates, and sibling collisions at definition time", () => {
    expect(() => defineCommand({ alias: "Bad" })).toThrow(TypeError);
    expect(() => defineCommand({ alias: ["i", "i"] })).toThrow(TypeError);
    expect(() =>
      defineCommand({
        name: "tool",
        subCommands: {
          install: defineCommand({ alias: "install" }),
        },
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineCommand({
        name: "tool",
        subCommands: {
          install: defineCommand({ alias: "i" }),
          i: defineCommand({}),
        },
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineCommand({
        name: "tool",
        subCommands: {
          install: defineCommand({ alias: "a" }),
          add: defineCommand({ alias: "a" }),
        },
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineCommand({
        name: "tool",
        subCommands: {
          install: defineCommand({ alias: "hidden-cmd" }),
          "hidden-cmd": defineCommand({ hidden: true }),
        },
      }),
    ).toThrow(TypeError);

    // Same alias under different parents is valid.
    expect(() =>
      defineCommand({
        name: "tool",
        subCommands: {
          a: defineCommand({ subCommands: { run: defineCommand({ alias: "r" }) } }),
          b: defineCommand({ subCommands: { run: defineCommand({ alias: "r" }) } }),
        },
      }),
    ).not.toThrow();
  });
});

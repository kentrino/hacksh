import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  assertRootCommandTree,
  assertUniqueConfigKeys,
  assertUniqueEnvNames,
  assertValidCommandName,
  assertValidEnvPrefix,
  builtinFlags,
  commandEnvPath,
  commandEnvPrefix,
  describeOptions,
  envEncoding,
  findSubcommand,
  formatValidationIssues,
  jsonObject,
  lookupConfigValue,
  optionEnvNames,
  ownedArgv,
  readEnvValue,
  renderExplanation,
  resolveArgLayers,
  resolveCommandPath,
  resolveCommandRoute,
  runtimeEnvNames,
  settleCommandArgs,
  tokenizeCommandArgs,
  validateCommand,
  type CommandSpec,
  type LoadedConfig,
} from "./index.ts";

describe("@hacksh/parser command declaration, lookup, and validation", () => {
  it("validates kebab-case command names", () => {
    expect(assertValidCommandName("deploy")).toBe("deploy");
    expect(assertValidCommandName("my-cli-2")).toBe("my-cli-2");
    expect(() => assertValidCommandName("MyCli")).toThrow(TypeError);
    expect(() => assertValidCommandName("my--cli")).toThrow(TypeError);
    expect(() => assertValidCommandName("1cli")).toThrow(TypeError);
    expect(() => assertValidCommandName("")).toThrow(TypeError);
  });

  it("preserves exact object identity in validateCommand, findSubcommand, and resolveCommandPath", () => {
    interface TaggedCommand extends CommandSpec {
      readonly tag: string;
    }
    const leaf: TaggedCommand = {
      tag: "leaf",
      args: z.object({ dryRun: z.boolean().default(false) }),
    };
    const parent: TaggedCommand = {
      tag: "parent",
      subCommands: { apply: leaf },
    };
    const root: TaggedCommand = {
      name: "infra",
      tag: "root",
      subCommands: { plan: parent },
    };

    const validated = validateCommand(root);
    expect(validated).toBe(root);
    expect(validated.tag).toBe("root");

    const found = findSubcommand(root, "plan");
    expect(found).toBe(parent);
    expect(findSubcommand(root, "missing")).toBeUndefined();
    expect(findSubcommand(root, "toString")).toBeUndefined();

    const resolved = resolveCommandPath(root, ["plan", "apply"]);
    expect(resolved.unknownToken).toBeUndefined();
    expect(resolved.command).toBe(leaf);

    const unknown = resolveCommandPath(root, ["plan", "nope"]);
    expect(unknown.command).toBe(parent);
    expect(unknown.unknownToken).toBe("nope");
  });

  it("rejects invalid schemas and root command tree collisions", () => {
    expect(() =>
      validateCommand({
        args: z.object({ help: z.boolean() }),
      }),
    ).toThrow(/conflicts with the builtin --help/);

    expect(() =>
      validateCommand({
        args: z.object({ noColor: z.boolean() }),
      }),
    ).toThrow(/conflicts with --no- negation/);

    expect(() =>
      validateCommand({
        args: z.object({
          a: z.string().meta({ alias: "x" }),
          b: z.string().meta({ alias: "x" }),
        }),
      }),
    ).toThrow(/Duplicate alias `x`/);

    expect(() => assertRootCommandTree({ description: "unnamed" })).toThrow(
      /root command must define a name/,
    );

    const collidingTree: CommandSpec = {
      name: "app",
      args: z.object({ verbose: z.boolean().default(false).meta({ alias: "v" }) }),
      subCommands: {
        run: {
          args: z.object({ verify: z.boolean().default(false).meta({ alias: "v" }) }),
        },
      },
    };
    expect(() => assertRootCommandTree(collidingTree)).toThrow(
      /Option `-v` on `run` collides with `-v` on `app`/,
    );

    const missingRootKey: CommandSpec = {
      name: "app",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: {
        run: {
          rootArgs: z.object({ region: z.string() }),
        },
      },
    };
    expect(() => assertRootCommandTree(missingRootKey)).toThrow(
      /Command `run` rootArgs key `region` is not defined on the root command/,
    );
  });
});

describe("@hacksh/parser builtinFlags and tokenization", () => {
  it("reports builtin flags and drops short forms claimed by command or ancestor aliases", () => {
    const root: CommandSpec = {
      name: "tool",
      args: z.object({ host: z.string().optional().meta({ alias: "h" }) }),
    };
    const child: CommandSpec = {
      args: z.object({ verbose: z.boolean().default(false).meta({ alias: "v" }) }),
    };

    expect(builtinFlags({ name: "plain" }, { version: true })).toEqual([
      { name: "help", flags: ["-h", "--help"], description: "Show help" },
      { name: "version", flags: ["-v", "--version"], description: "Show version" },
    ]);

    expect(builtinFlags(child, { version: true, ancestors: [root] })).toEqual([
      { name: "help", flags: ["--help"], description: "Show help" },
      { name: "version", flags: ["--version"], description: "Show version" },
    ]);

    expect(builtinFlags(child, { version: false })).toEqual([
      { name: "help", flags: ["-h", "--help"], description: "Show help" },
    ]);
  });

  it("tokenizes options, negation, builtins, passthrough, and splits clustered flags by owner", () => {
    const root: CommandSpec = {
      name: "tool",
      args: z.object({
        verbose: z.boolean().default(false).meta({ alias: "v" }),
      }),
    };
    const child: CommandSpec = {
      args: z.object({
        force: z.boolean().default(false).meta({ alias: "f" }),
        color: z.boolean().default(true),
      }),
    };

    const argv = ["-vf", "--no-color", "--help", "--", "--extra"];
    const tokenized = tokenizeCommandArgs(child, argv, [root], false);
    expect(tokenized.help).toBe(true);
    expect(tokenized.version).toBe(false);
    expect(tokenized.passthrough).toEqual(["--extra"]);
    expect(ownedArgv(argv, tokenized, 0)).toEqual(["-v"]);
    expect(ownedArgv(argv, tokenized, undefined)).toEqual(["-f", "--no-color", "--help"]);
  });
});

describe("@hacksh/parser layer precedence, env, config, and validation", () => {
  const command: CommandSpec = {
    name: "demo",
    args: z.object({
      profile: z.string().default("default-profile"),
      note: z.string().optional(),
      dryRun: z.boolean().default(false),
      tag: z.array(z.string()).optional(),
      meta: z.record(z.string(), z.string()).optional(),
    }),
  };

  const config: LoadedConfig = {
    layers: [
      {
        scope: "project",
        file: "/repo/demo.config.json",
        data: { profile: "project-profile", note: "from-project" },
      },
      {
        scope: "user",
        file: "/home/.config/demo/config.json",
        data: { profile: "user-profile", note: "from-user" },
      },
    ],
  };

  it("applies CLI > env > project config > user config > default precedence", async () => {
    const envPath = commandEnvPath("demo", []);

    const fromDefault = await settleCommandArgs(command, tokenizeCommandArgs(command, []), {
      sources: { env: {}, envPath },
    });
    expect(fromDefault.issues).toEqual([]);
    expect(fromDefault.args).toMatchObject({ profile: "default-profile", dryRun: false });

    const fromProject = await settleCommandArgs(command, tokenizeCommandArgs(command, []), {
      sources: { env: {}, envPath, config },
    });
    expect(fromProject.issues).toEqual([]);
    expect(fromProject.args).toMatchObject({ profile: "project-profile", note: "from-project" });

    const fromEnv = await settleCommandArgs(command, tokenizeCommandArgs(command, []), {
      sources: { env: { DEMO_PROFILE: "env-profile", DEMO_DRY_RUN: "true" }, envPath, config },
    });
    expect(fromEnv.issues).toEqual([]);
    expect(fromEnv.args).toMatchObject({ profile: "env-profile", dryRun: true });

    const fromCli = await settleCommandArgs(
      command,
      tokenizeCommandArgs(command, ["--profile", "cli-profile", "--no-dry-run"]),
      {
        sources: { env: { DEMO_PROFILE: "env-profile", DEMO_DRY_RUN: "true" }, envPath, config },
      },
    );
    expect(fromCli.issues).toEqual([]);
    expect(fromCli.args).toMatchObject({ profile: "cli-profile", dryRun: false });
  });

  it("distinguishes explicit empty string on CLI from empty env var (treated as unset)", async () => {
    const envPath = commandEnvPath("demo", []);

    // Empty env var falls back to config
    const emptyEnv = await settleCommandArgs(command, tokenizeCommandArgs(command, []), {
      sources: { env: { DEMO_NOTE: "" }, envPath, config },
    });
    expect(emptyEnv.issues).toEqual([]);
    expect(emptyEnv.args).toMatchObject({ note: "from-project" });

    // Explicit empty CLI value overrides env and config
    const emptyCli = await settleCommandArgs(command, tokenizeCommandArgs(command, ["--note="]), {
      sources: { env: { DEMO_NOTE: "from-env" }, envPath, config },
    });
    expect(emptyCli.issues).toEqual([]);
    expect(emptyCli.args).toMatchObject({ note: "" });
  });

  it("returns structured validation issues and formats them", async () => {
    const envPath = commandEnvPath("demo", []);
    const badEnv = await settleCommandArgs(command, tokenizeCommandArgs(command, []), {
      sources: { env: { DEMO_DRY_RUN: "maybe" }, envPath },
    });
    expect(badEnv.issues).toEqual([
      {
        arg: "DEMO_DRY_RUN",
        message: "expects true, false, 1, 0",
        reason: "invalid-boolean",
        option: "dry-run",
        env: "DEMO_DRY_RUN",
      },
    ]);
    expect(formatValidationIssues(badEnv.issues)).toBe(
      "Invalid arguments:\n  DEMO_DRY_RUN: expects true, false, 1, 0",
    );

    const unknown = resolveArgLayers(command, tokenizeCommandArgs(command, ["--unknown"]), {
      sources: { envPath },
      allowUnknownArgs: false,
    });
    expect(unknown.unexpectedIssues).toEqual([
      { arg: "--unknown", message: "unexpected argument", reason: "unexpected-argument" },
    ]);
  });

  it("handles config lookup and unique key collision checks", () => {
    expect(lookupConfigValue({ a: { b: 42 } }, ["a", "b"])).toEqual({ found: true, value: 42 });
    expect(lookupConfigValue({ a: { b: undefined } }, ["a", "b"])).toEqual({ found: false });
    expect(lookupConfigValue({ a: [1, 2] }, ["a", "0"])).toEqual({ found: false });

    const collidingConfig: CommandSpec = {
      name: "app",
      args: z.object({
        first: z.string().optional().meta({ config: "shared" }),
        second: z.string().optional().meta({ config: "shared" }),
      }),
    };
    expect(() => assertUniqueConfigKeys(collidingConfig)).toThrow(
      /Config key `shared` is used by both/,
    );

    const subcommandCollision: CommandSpec = {
      name: "app",
      args: z.object({
        deploy: z.string().optional(),
      }),
      subCommands: {
        deploy: {},
      },
    };
    expect(() => assertUniqueConfigKeys(subcommandCollision)).toThrow(
      /conflicts with subcommand `deploy`/,
    );
  });

  it("handles env names, runtime env reservation, and JSON encodings", () => {
    expect(commandEnvPrefix("my-app")).toBe("MY_APP");
    expect(assertValidEnvPrefix("MY_APP")).toBe("MY_APP");
    expect(runtimeEnvNames("MY_APP")).toEqual({
      logLevel: "MY_APP_LOG_LEVEL",
      logFile: "MY_APP_LOG_FILE",
      logDir: "MY_APP_LOG_DIR",
    });

    const reservedConflict: CommandSpec = {
      name: "my-app",
      args: z.object({ logLevel: z.string().optional() }),
    };
    expect(() => assertUniqueEnvNames([{ command: reservedConflict, path: ["my-app"] }])).toThrow(
      /conflicts with built-in runtime variable `MY_APP_LOG_LEVEL`/,
    );

    expect(() =>
      assertUniqueEnvNames([{ command: reservedConflict, path: ["my-app"] }], {
        reserveRuntimeEnv: false,
      }),
    ).not.toThrow();

    expect(optionEnvNames(reservedConflict, ["my-app"]).get("logLevel")).toBe("MY_APP_LOG_LEVEL");
    expect(readEnvValue({ A: "1", B: "" }, "A")).toBe("1");
    expect(readEnvValue({ A: "1", B: "" }, "B")).toBeUndefined();
    expect(jsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(jsonObject("[1]")).toBeUndefined();
    expect(jsonObject("null")).toBeUndefined();
    expect(envEncoding("repeatable")?.decode('["a","b"]')).toEqual(["a", "b"]);
    expect(envEncoding("repeatable")?.decode("[1]")).toBeUndefined();
    expect(envEncoding("json")?.decode('{"k":"v"}')).toEqual({ k: "v" });
    expect(envEncoding("single")).toBeUndefined();
  });
});

describe("@hacksh/parser provenance rendering", () => {
  it("renders adopted values, shadowed sources, redacted secrets, and validation issues", () => {
    const rendered = renderExplanation({
      ok: false,
      commandPath: ["deploy"],
      segments: [
        {
          commandPath: [],
          values: [
            {
              name: "token",
              kind: "option",
              flag: "--token",
              status: "set",
              source: { kind: "env", name: "APP_TOKEN" },
              redacted: true,
              shadowed: [
                {
                  source: {
                    kind: "config",
                    scope: "project",
                    file: "/repo/app.config.json",
                    keyPath: ["token"],
                  },
                  redacted: true,
                },
              ],
            },
            {
              name: "region",
              kind: "option",
              flag: "--region",
              status: "unset",
              shadowed: [],
            },
          ],
        },
      ],
      issues: [
        {
          arg: "--region",
          message: "Required",
          reason: "missing-argument",
          option: "region",
        },
      ],
    });

    expect(rendered).toContain("(root)");
    expect(rendered).toContain("--token  [REDACTED]  env APP_TOKEN");
    expect(rendered).toContain("project /repo/app.config.json token  [REDACTED]");
    expect(rendered).toContain("--region  (unset)");
    expect(rendered).toContain("Invalid arguments:\n  --region: Required");
  });
});

describe("@hacksh/parser describeOptions", () => {
  it("describes named options in declaration order and excludes positionals", () => {
    const spec: CommandSpec = {
      name: "demo",
      args: z.object({
        positionals: z.tuple([z.string()]),
        dryRun: z
          .boolean()
          .default(false)
          .meta({ alias: ["d", "D"], description: "Dry run" }),
        "log-format": z.enum(["text", "json"]).default("text").meta({ alias: "f" }),
        tag: z.array(z.string()).optional().meta({ alias: "t" }),
        payload: z.object({ a: z.number() }).optional(),
      }),
    };

    const described = describeOptions(spec);
    expect(
      described.map(({ key, kebabName, aliases, acceptedNames, takesValue, form, info }) => ({
        key,
        kebabName,
        aliases,
        acceptedNames,
        takesValue,
        form,
        description: info.description,
      })),
    ).toEqual([
      {
        key: "dryRun",
        kebabName: "dry-run",
        aliases: ["d", "D"],
        acceptedNames: ["dry-run", "dryRun", "d", "D"],
        takesValue: false,
        form: "single",
        description: "Dry run",
      },
      {
        key: "log-format",
        kebabName: "log-format",
        aliases: ["f"],
        acceptedNames: ["log-format", "f"],
        takesValue: true,
        form: "single",
        description: undefined,
      },
      {
        key: "tag",
        kebabName: "tag",
        aliases: ["t"],
        acceptedNames: ["tag", "t"],
        takesValue: true,
        form: "repeatable",
        description: undefined,
      },
      {
        key: "payload",
        kebabName: "payload",
        aliases: [],
        acceptedNames: ["payload"],
        takesValue: true,
        form: "json",
        description: undefined,
      },
    ]);
  });
});

describe("@hacksh/parser subcommand aliases", () => {
  it("resolves nested aliases to canonical names without mutating argv", () => {
    const leaf: CommandSpec = { alias: ["i", "add"] };
    const group: CommandSpec = { alias: "p", subCommands: { install: leaf } };
    const root: CommandSpec = {
      name: "tool",
      alias: "t",
      subCommands: { pkg: group },
    };

    const argv = ["p", "add", "--", "extra"];
    const snapshot = [...argv];
    const route = resolveCommandRoute(root, argv);
    expect(argv).toEqual(snapshot);
    expect(route.command).toBe(leaf);
    expect(route.name).toBe("install");
    expect(route.commandPath).toEqual(["pkg", "install"]);
    expect(route.parents.map((parent) => parent.name)).toEqual(["tool", "pkg"]);
    expect(route.tokenized.passthrough).toEqual(["extra"]);

    // Root alias is ignored.
    const rootAliasRoute = resolveCommandRoute(root, ["t"]);
    expect(rootAliasRoute.unknownToken).toBe("t");
    expect(rootAliasRoute.candidates).toEqual(["pkg"]);

    // Partial match does not trigger.
    const partialRoute = resolveCommandRoute(root, ["p", "ad"]);
    expect(partialRoute.unknownToken).toBe("ad");
    expect(partialRoute.commandPath).toEqual(["pkg"]);
    expect(partialRoute.candidates).toEqual(["install"]);
  });

  it("rejects invalid alias names, self-duplicates, and sibling collisions including hidden commands", () => {
    expect(() => validateCommand({ alias: "BadName" })).toThrow(TypeError);
    expect(() => validateCommand({ alias: "" })).toThrow(TypeError);
    expect(() => validateCommand({ alias: "a--b" })).toThrow(TypeError);
    expect(() => validateCommand({ alias: 123 as never })).toThrow(TypeError);
    expect(() => validateCommand({ alias: ["i", "i"] })).toThrow(TypeError);

    expect(() =>
      validateCommand({
        name: "tool",
        subCommands: { install: { alias: "install" } },
      }),
    ).toThrow(TypeError);

    expect(() =>
      validateCommand({
        name: "tool",
        subCommands: {
          install: { alias: "i" },
          i: {},
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      validateCommand({
        name: "tool",
        subCommands: {
          i: {},
          install: { alias: "i" },
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      validateCommand({
        name: "tool",
        subCommands: {
          install: { alias: "a" },
          add: { alias: "a" },
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      validateCommand({
        name: "tool",
        subCommands: {
          install: { alias: "secret" },
          secret: { hidden: true },
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      validateCommand({
        name: "tool",
        subCommands: {
          install: { alias: "x" },
          secret: { hidden: true, alias: "x" },
        },
      }),
    ).toThrow(TypeError);

    // assertRootCommandTree also rejects unvalidated plain objects with collisions.
    expect(() =>
      assertRootCommandTree({
        name: "tool",
        subCommands: {
          pkg: {
            subCommands: {
              install: { alias: "i" },
              init: { alias: "i" },
            },
          },
        },
      }),
    ).toThrow(TypeError);

    // Same alias under different parents is allowed.
    expect(() =>
      assertRootCommandTree({
        name: "tool",
        subCommands: {
          pkg: { alias: "p", subCommands: { install: { alias: "i" } } },
          plugin: { subCommands: { install: { alias: "i" } } },
        },
      }),
    ).not.toThrow();
  });
});

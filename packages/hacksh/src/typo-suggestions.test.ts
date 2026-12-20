import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createPlainPrinter, normalizeJson, type Printer } from "@hacksh/plain-printer";
import { defineCommand, explainCommand, HackshError, parseArgs, runCommand } from "./index.ts";

const silentPrinter = { print: () => undefined };

async function captureError(
  invoke: (onError: (error: HackshError) => void) => Promise<number>,
): Promise<{ exitCode: number; error: HackshError }> {
  let reported: HackshError | undefined;
  const exitCode = await invoke((error) => {
    reported = error;
  });
  expect(reported).toBeInstanceOf(HackshError);
  return { exitCode, error: reported! };
}

function capturePrettyAndJson() {
  const prettyStderr: string[] = [];
  const pretty = createPlainPrinter({
    color: false,
    symbols: "unicode",
    stdout: { write: () => undefined },
    stderr: { write: (chunk) => void prettyStderr.push(String(chunk)) },
  });
  const jsonLines: string[] = [];
  const json: Printer = {
    print: (event) => {
      jsonLines.push(JSON.stringify(normalizeJson(event)));
    },
  };
  return {
    pretty,
    json,
    readPretty: () => prettyStderr.join(""),
    readJsonEvents: () => jsonLines.map((line) => JSON.parse(line) as Record<string, any>),
  };
}

describe("typo suggestions", () => {
  it("suggests deploy for deply and --output for --ouptut=json in human-readable and JSON output with the same order", async () => {
    const deployRun = vi.fn(() => 0);
    const root = defineCommand({
      name: "app",
      subCommands: {
        deploy: defineCommand({
          args: z.object({
            output: z.string().optional(),
            format: z.enum(["json", "text"]).optional(),
          }),
          run: deployRun,
        }),
        destroy: defineCommand({ run: () => 0 }),
      },
    });

    // Unknown command: deply -> deploy
    const cmdOut = capturePrettyAndJson();
    const cmdPrettyCode = await runCommand(root, ["deply"], { printer: cmdOut.pretty });
    const cmdJsonCode = await runCommand(root, ["deply"], { printer: cmdOut.json });
    expect(cmdPrettyCode).toBe(2);
    expect(cmdJsonCode).toBe(2);
    expect(deployRun).not.toHaveBeenCalled();

    const cmdJsonError = cmdOut.readJsonEvents().find((event) => event.type === "error")?.error;
    expect(cmdJsonError).toMatchObject({
      kind: "usage",
      reason: "unknown-command",
      route: {
        commandPath: [],
        token: "deply",
        candidates: ["deploy", "destroy"],
        suggestions: ["deploy"],
      },
    });
    expect(cmdOut.readPretty()).toContain("Unknown command `deply`. Did you mean `deploy`?");
    expect(cmdJsonError.message).toContain("Unknown command `deply`. Did you mean `deploy`?");

    // Unknown long option with inline value: --ouptut=json -> --output (value never leaked)
    const optOut = capturePrettyAndJson();
    const optPrettyCode = await runCommand(root, ["deploy", "--ouptut=json"], {
      printer: optOut.pretty,
    });
    const optJsonCode = await runCommand(root, ["deploy", "--ouptut=json"], {
      printer: optOut.json,
    });
    expect(optPrettyCode).toBe(2);
    expect(optJsonCode).toBe(2);
    expect(deployRun).not.toHaveBeenCalled();

    const optJsonError = optOut.readJsonEvents().find((event) => event.type === "error")?.error;
    expect(optJsonError).toMatchObject({
      kind: "validation",
      reason: "invalid-arguments",
      issues: [
        {
          arg: "--ouptut",
          message: "unexpected argument",
          reason: "unexpected-argument",
          suggestions: ["--output"],
        },
      ],
    });
    expect(optOut.readPretty()).toContain(
      "  --ouptut: unexpected argument. Did you mean --output?",
    );
    expect(optJsonError.message).toContain(
      "  --ouptut: unexpected argument. Did you mean --output?",
    );
    expect(optOut.readPretty()).not.toContain("=json");
    expect(JSON.stringify(optJsonError)).not.toContain("=json");
  });

  it("keeps the same suggestion order in human-readable and JSON errors for ties", async () => {
    const root = defineCommand({
      name: "app",
      subCommands: {
        bat: defineCommand({ run: () => 0 }),
        bar: defineCommand({ run: () => 0 }),
        baz: defineCommand({ run: () => 0 }),
        ban: defineCommand({ run: () => 0 }),
      },
    });

    const out = capturePrettyAndJson();
    await runCommand(root, ["bax"], { printer: out.pretty });
    await runCommand(root, ["bax"], { printer: out.json });

    const jsonError = out.readJsonEvents().find((event) => event.type === "error")?.error;
    expect(jsonError.route.suggestions).toEqual(["ban", "bar", "bat"]);
    expect(jsonError.route.candidates).toEqual(["bat", "bar", "baz", "ban"]);
    expect(out.readPretty()).toContain(
      "Unknown command `bax`. Did you mean `ban`, `bar`, or `bat`?",
    );
    expect(jsonError.message).toContain(
      "Unknown command `bax`. Did you mean `ban`, `bar`, or `bat`?",
    );
  });

  it("never suggests hidden subcommands, aliases, or subcommands from other hierarchy levels", async () => {
    const root = defineCommand({
      name: "app",
      subCommands: {
        deploy: defineCommand({
          alias: ["ship", "push"],
          subCommands: {
            staging: defineCommand({ run: () => 0 }),
            secret: defineCommand({ hidden: true, run: () => 0 }),
          },
        }),
        internal: defineCommand({ hidden: true, run: () => 0 }),
      },
    });

    // Hidden subcommand at root: "internl" must not suggest "internal"
    const hiddenRoot = await captureError((onError) =>
      runCommand(root, ["internl"], { printer: silentPrinter, onError }),
    );
    expect(hiddenRoot.error.detail).toMatchObject({
      kind: "usage",
      reason: "unknown-command",
      route: { commandPath: [], token: "internl", candidates: ["deploy"] },
    });
    expect(
      hiddenRoot.error.detail.kind === "usage" && hiddenRoot.error.detail.route,
    ).not.toHaveProperty("suggestions");

    // Subcommand alias: "shpi" must not suggest alias "ship" or canonical "deploy"
    const aliasTypo = await captureError((onError) =>
      runCommand(root, ["shpi"], { printer: silentPrinter, onError }),
    );
    expect(
      aliasTypo.error.detail.kind === "usage" && aliasTypo.error.detail.route,
    ).not.toHaveProperty("suggestions");

    // Child-level subcommand "staging" must not be suggested at root
    const childAtRoot = await captureError((onError) =>
      runCommand(root, ["stagin"], { printer: silentPrinter, onError }),
    );
    expect(
      childAtRoot.error.detail.kind === "usage" && childAtRoot.error.detail.route,
    ).not.toHaveProperty("suggestions");

    // Parent-level subcommand "deploy" and hidden child "secret" must not be suggested under "deploy"
    const parentAtChild = await captureError((onError) =>
      runCommand(root, ["deploy", "deply"], { printer: silentPrinter, onError }),
    );
    expect(parentAtChild.error.detail).toMatchObject({
      kind: "usage",
      reason: "unknown-command",
      route: { commandPath: ["deploy"], token: "deply", candidates: ["staging"] },
    });
    expect(
      parentAtChild.error.detail.kind === "usage" && parentAtChild.error.detail.route,
    ).not.toHaveProperty("suggestions");

    const hiddenChild = await captureError((onError) =>
      runCommand(root, ["deploy", "secrt"], { printer: silentPrinter, onError }),
    );
    expect(
      hiddenChild.error.detail.kind === "usage" && hiddenChild.error.detail.route,
    ).not.toHaveProperty("suggestions");
  });

  it("suggests only options valid at the failing position (root options inherited, siblings/children excluded, builtins scoped)", async () => {
    const root = defineCommand({
      name: "app",
      version: "1.0.0",
      args: z.object({
        verbose: z.boolean().default(false),
      }),
      subCommands: {
        db: defineCommand({
          args: z.object({
            schema: z.string().optional(),
          }),
          subCommands: {
            migrate: defineCommand({
              args: z.object({
                dryRun: z.boolean().default(false),
                target: z.string().optional(),
              }),
              run: () => 0,
            }),
          },
        }),
        build: defineCommand({
          args: z.object({
            bundle: z.string().optional(),
          }),
          run: () => 0,
        }),
      },
    });

    // At db migrate: own options + root options + --help are valid;
    // intermediate parent (--schema), sibling (--bundle), and --version are NOT valid.
    const ownAndRoot = await captureError((onError) =>
      runCommand(
        root,
        [
          "db",
          "migrate",
          "--dryRn",
          "--no-dry-rn",
          "--verboze",
          "--no-verboze",
          "--hlp",
          "--scheam",
          "--bundel",
          "--versoin",
        ],
        { printer: silentPrinter, onError },
      ),
    );
    expect(ownAndRoot.exitCode).toBe(2);
    expect(ownAndRoot.error.detail.kind).toBe("validation");
    if (ownAndRoot.error.detail.kind !== "validation") return;
    expect(ownAndRoot.error.detail.issues).toEqual([
      {
        arg: "--dryRn",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--dry-run"],
      },
      {
        arg: "--no-dry-rn",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--no-dry-run"],
      },
      {
        arg: "--verboze",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--verbose"],
      },
      {
        arg: "--no-verboze",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--no-verbose"],
      },
      {
        arg: "--hlp",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--help"],
      },
      { arg: "--scheam", message: "unexpected argument", reason: "unexpected-argument" },
      { arg: "--bundel", message: "unexpected argument", reason: "unexpected-argument" },
      { arg: "--versoin", message: "unexpected argument", reason: "unexpected-argument" },
    ]);

    // At root: --version IS valid (version is declared), child options (--bundle) are NOT valid.
    const atRoot = await captureError((onError) =>
      runCommand(root, ["--versoin", "--bundel", "build"], { printer: silentPrinter, onError }),
    );
    expect(atRoot.error.detail.kind).toBe("validation");
    if (atRoot.error.detail.kind !== "validation") return;
    expect(atRoot.error.detail.issues).toEqual([
      {
        arg: "--versoin",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--version"],
      },
      { arg: "--bundel", message: "unexpected argument", reason: "unexpected-argument" },
    ]);

    // Root without version declared: --version is NOT suggested
    const noVersionRoot = defineCommand({
      name: "app",
      args: z.object({ verbose: z.boolean().default(false) }),
      run: () => 0,
    });
    const noVer = await captureError((onError) =>
      runCommand(noVersionRoot, ["--versoin"], { printer: silentPrinter, onError }),
    );
    expect(
      noVer.error.detail.kind === "validation" && noVer.error.detail.issues[0],
    ).not.toHaveProperty("suggestions");
  });

  it("handles distance boundaries, duplicates, negation opt-in, and no-match omission", async () => {
    const command = defineCommand({
      name: "app",
      args: z.object({
        ab: z.string().optional(),
        dryRun: z.boolean().default(false),
        output: z.string().optional(),
      }),
      run: () => 0,
    });

    // Length <= 2 (--ac vs ab): no suggestion
    // Length 5 dist 2 (--dplyx): no suggestion
    // Camel + kebab duplicate (--dryrun matches both dryRun and dry-run -> single --dry-run)
    // Negated value option (--no-ouptut): no suggestion because output takes a value
    // No match (--zzzzzz): suggestions omitted
    const result = await captureError((onError) =>
      runCommand(command, ["--ac", "--dplyx", "--dryrun", "--no-ouptut", "--zzzzzz"], {
        printer: silentPrinter,
        onError,
      }),
    );
    expect(result.error.detail.kind).toBe("validation");
    if (result.error.detail.kind !== "validation") return;
    expect(result.error.detail.issues).toEqual([
      { arg: "--ac", message: "unexpected argument", reason: "unexpected-argument" },
      { arg: "--dplyx", message: "unexpected argument", reason: "unexpected-argument" },
      {
        arg: "--dryrun",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--dry-run"],
      },
      { arg: "--no-ouptut", message: "unexpected argument", reason: "unexpected-argument" },
      { arg: "--zzzzzz", message: "unexpected argument", reason: "unexpected-argument" },
    ]);
  });

  it("excludes short flags, enum values, positionals, args after --, and forwarded unknown args", async () => {
    const command = defineCommand({
      name: "app",
      args: z.object({
        output: z.string().optional(),
        format: z.enum(["json", "yaml"]).optional(),
        positionals: z.tuple([z.string().optional()]),
      }),
      run: () => 0,
    });

    // Short flag and excess positional: no suggestions
    const shortAndPos = await captureError((onError) =>
      runCommand(command, ["-x", "first", "output"], { printer: silentPrinter, onError }),
    );
    expect(shortAndPos.error.detail.kind).toBe("validation");
    if (shortAndPos.error.detail.kind !== "validation") return;
    expect(shortAndPos.error.detail.issues).toEqual([
      { arg: "-x", message: "unexpected argument", reason: "unexpected-argument" },
      { arg: "output", message: "unexpected argument", reason: "unexpected-argument" },
    ]);

    // Enum value typo: no suggestions
    const enumTypo = await captureError((onError) =>
      runCommand(command, ["--format", "jsno"], { printer: silentPrinter, onError }),
    );
    expect(enumTypo.error.detail.kind).toBe("validation");
    if (enumTypo.error.detail.kind !== "validation") return;
    expect(enumTypo.error.detail.issues[0]).not.toHaveProperty("suggestions");

    // Args after --: passed through, no error
    expect(await runCommand(command, ["--", "--ouptut=json"], { printer: silentPrinter })).toBe(0);

    // Forwarded unknown args (allowUnknownArgs: true): no error
    const forwarding = defineCommand({
      ...command,
      allowUnknownArgs: true,
    });
    expect(await runCommand(forwarding, ["--ouptut=json"], { printer: silentPrinter })).toBe(0);
  });

  it("does not suggest builtins in standalone parseArgs, and includes suggestions in explainCommand", async () => {
    const command = defineCommand({
      name: "app",
      version: "1.0.0",
      args: z.object({
        output: z.string().optional(),
      }),
      run: () => 0,
    });

    const parseArgsError = await parseArgs(command, ["--ouptut=json", "--hlp", "--versoin"]).catch(
      (error: unknown) => error,
    );
    expect(parseArgsError).toBeInstanceOf(HackshError);
    const detail = (parseArgsError as HackshError).detail;
    expect(detail.kind).toBe("validation");
    if (detail.kind !== "validation") return;
    expect(detail.issues).toEqual([
      {
        arg: "--ouptut",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--output"],
      },
      { arg: "--hlp", message: "unexpected argument", reason: "unexpected-argument" },
      { arg: "--versoin", message: "unexpected argument", reason: "unexpected-argument" },
    ]);

    const explained = await explainCommand(command, ["--ouptut=json", "--hlp"]);
    expect(explained.ok).toBe(false);
    expect(explained.issues).toEqual([
      {
        arg: "--ouptut",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--output"],
      },
      {
        arg: "--hlp",
        message: "unexpected argument",
        reason: "unexpected-argument",
        suggestions: ["--help"],
      },
    ]);
  });
});

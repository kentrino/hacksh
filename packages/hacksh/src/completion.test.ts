import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  describeCommandTree,
  renderUsage,
  runCommand,
  summarizeUsage,
} from "./index.ts";
import { completeCommand, renderZshCompletionScript } from "./completion.ts";
import { runTestCommand } from "./testing.ts";

function captureOutput() {
  let text = "";
  return {
    stream: {
      isTTY: false,
      write(chunk: string) {
        text += chunk;
      },
    },
    read: () => text,
  };
}

describe("shell completion opt-in and collisions", () => {
  it("does not reserve `completion` or `__complete` when completion is not enabled", async () => {
    const customRun = vi.fn(() => 0);
    const root = defineCommand({
      name: "tool",
      subCommands: {
        completion: defineCommand({ run: customRun }),
      },
    });

    const result = await runTestCommand(root, ["completion"]);
    expect(result.exitCode).toBe(0);
    expect(customRun).toHaveBeenCalledTimes(1);

    const unknown = await runTestCommand(root, ["__complete", "v1", "--", ""]);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.error?.detail).toMatchObject({ kind: "usage", reason: "unknown-command" });
  });

  it("rejects colliding `completion` subcommand or alias at definition time", () => {
    expect(() =>
      defineCommand({
        name: "tool",
        completion: true,
        subCommands: {
          completion: defineCommand({ run() {} }),
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      defineCommand({
        name: "tool",
        completion: true,
        subCommands: {
          comp: defineCommand({ alias: "completion", run() {} }),
        },
      }),
    ).toThrow(TypeError);

    expect(() =>
      defineCommand({
        name: "tool",
        completion: "zsh" as never,
      }),
    ).toThrow(TypeError);
  });

  it("rejects `completion` enabled on a non-root subcommand", async () => {
    const root = defineCommand({
      name: "tool",
      subCommands: {
        child: defineCommand({ completion: true }),
      },
    });

    expect(() => describeCommandTree(root)).toThrow(TypeError);
    await expect(runCommand(root, ["child"])).rejects.toThrow(TypeError);
  });

  it("exposes `completion` in tree and usage, and keeps `__complete` hidden", () => {
    const root = defineCommand({
      name: "tool",
      completion: true,
      subCommands: {
        deploy: defineCommand({ run() {} }),
      },
    });

    const tree = describeCommandTree(root);
    const names = tree.commands.map((cmd) => cmd.name);
    expect(names).toContain("completion");
    expect(names).not.toContain("__complete");

    const usage = summarizeUsage(root);
    expect(usage.commands.map((cmd) => cmd.name)).toContain("completion");
    expect(usage.commands.map((cmd) => cmd.name)).not.toContain("__complete");

    const help = renderUsage(root);
    expect(help).toContain("completion");
    expect(help).not.toContain("__complete");
  });
});

describe("completion subcommands (`completion zsh` and `completion install`)", () => {
  it("prints the zsh completion script to stdout and rejects unsupported shells", async () => {
    const root = defineCommand({
      name: "my-tool",
      completion: true,
      args: z.object({ requiredRoot: z.string() }),
      subCommands: {
        status: defineCommand({ run() {} }),
      },
    });

    const res = await runTestCommand(root, ["completion", "zsh"]);
    expect(res.exitCode).toBe(0);
    const printed = res.events
      .filter((event) => event.type === "output" && event.kind === "text")
      .map((event) => (event.type === "output" && event.kind === "text" ? event.text : ""))
      .join("");
    expect(printed).toBe(renderZshCompletionScript("my-tool"));
    expect(printed).toContain("#compdef my-tool");
    expect(printed).toContain("__complete v1 --");

    const unsupported = await runTestCommand(root, ["completion", "bash"]);
    expect(unsupported.exitCode).toBe(2);
  });

  it("installs to XDG_DATA_HOME or ~/.local/share without editing shell rc files", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "hacksh-comp-"));
    try {
      const homeDir = path.join(temp, "home");
      const xdgDataHome = path.join(temp, "xdg-data");
      const root = defineCommand({
        name: "my-tool",
        completion: true,
        args: z.object({ apiKey: z.string() }),
        run: () => 0,
      });

      // Normal execution does not write completion files
      await runTestCommand(root, ["--api-key", "k"], {
        homeDir,
        env: { XDG_DATA_HOME: xdgDataHome },
      });
      await expect(
        stat(path.join(xdgDataHome, "hacksh", "completions", "zsh", "_my-tool")),
      ).rejects.toThrow();

      // Explicit install with XDG_DATA_HOME
      const withXdg = await runTestCommand(root, ["completion", "install"], {
        homeDir,
        env: { XDG_DATA_HOME: xdgDataHome },
      });
      expect(withXdg.exitCode).toBe(0);
      const xdgFile = path.join(xdgDataHome, "hacksh", "completions", "zsh", "_my-tool");
      expect(await readFile(xdgFile, "utf8")).toBe(renderZshCompletionScript("my-tool"));
      const xdgText = withXdg.events
        .filter((e) => e.type === "output" && e.kind === "text")
        .map((e) => (e.type === "output" && e.kind === "text" ? e.text : ""))
        .join("");
      expect(xdgText).toContain(xdgFile);
      expect(xdgText).toContain(
        'fpath+=("${XDG_DATA_HOME:-$HOME/.local/share}/hacksh/completions/zsh")',
      );
      expect(xdgText).toContain("autoload -Uz compinit && compinit");

      // Explicit install without XDG_DATA_HOME falls back to homeDir/.local/share
      const withoutXdg = await runTestCommand(root, ["completion", "install"], {
        homeDir,
        env: {},
      });
      expect(withoutXdg.exitCode).toBe(0);
      const defaultFile = path.join(
        homeDir,
        ".local",
        "share",
        "hacksh",
        "completions",
        "zsh",
        "_my-tool",
      );
      expect(await readFile(defaultFile, "utf8")).toBe(renderZshCompletionScript("my-tool"));

      // Never touches ~/.zshrc
      await expect(stat(path.join(homeDir, ".zshrc"))).rejects.toThrow();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});

describe("`__complete` protocol and candidate generation", () => {
  function buildSampleCli(hooks?: { run?: () => number }) {
    const run = hooks?.run ?? vi.fn(() => 0);
    return defineCommand({
      name: "demo",
      version: "1.0.0",
      completion: true,
      args: z.object({
        verbose: z.boolean().optional().meta({ alias: "v" }),
        profile: z.enum(["default", "ci", "prod us"]).optional().meta({ alias: "p" }),
      }),
      subCommands: {
        deploy: defineCommand({
          alias: ["d", "dep"],
          args: z.object({
            env: z.enum(["dev", "staging", "prod"]),
            tag: z
              .array(z.enum(["alpha", "beta", "gamma"]))
              .optional()
              .meta({ alias: "t" }),
            dryRun: z.boolean().optional(),
            special: z.enum(["hello world", "a*b", "x'y", "$HOME", "$(id)"]).optional(),
            positionals: z.tuple([z.enum(["web", "worker"]).optional()]).optional(),
          }),
          subCommands: {
            rollback: defineCommand({
              args: z.object({
                helpLike: z.string().optional().meta({ alias: "h" }),
                revision: z.enum(["prev", "initial"]).optional(),
              }),
              run,
            }),
            internal: defineCommand({
              hidden: true,
              alias: "int",
              args: z.object({ secret: z.enum(["x", "y"]).optional() }),
              run,
            }),
          },
          run,
        }),
        secret: defineCommand({
          hidden: true,
          alias: "sec",
          subCommands: {
            nested: defineCommand({ run }),
          },
          run,
        }),
      },
    });
  }

  it("outputs NUL-separated candidates without logs or running handlers/selectPrinter", async () => {
    const run = vi.fn(() => 0);
    const selectPrinter = vi.fn(() => undefined);
    const root = buildSampleCli({ run });
    const stdout = captureOutput();

    const exitCode = await runCommand(root, ["__complete", "v1", "--", ""], {
      stdout: stdout.stream,
      env: { HACKSH_OUTPUT: "json", DEMO_LOG_LEVEL: "debug" },
      config: true,
      selectPrinter,
    });

    expect(exitCode).toBe(0);
    expect(stdout.read()).toBe("deploy\0completion");
    expect(run).not.toHaveBeenCalled();
    expect(selectPrinter).not.toHaveBeenCalled();
  });

  it("returns empty stdout and non-zero exit code on unknown version or missing separator", async () => {
    const root = buildSampleCli();

    for (const argv of [
      ["__complete"],
      ["__complete", "v2", "--", ""],
      ["__complete", "v1", "deploy"],
    ]) {
      const stdout = captureOutput();
      const exitCode = await runCommand(root, argv, { stdout: stdout.stream });
      expect(exitCode).not.toBe(0);
      expect(stdout.read()).toBe("");
    }
  });

  it("completes nested subcommands, resolves visible aliases, and excludes hidden commands", () => {
    const root = buildSampleCli();

    // Canonical names only, hidden `secret` excluded
    expect(completeCommand(root, [""])).toEqual(["deploy", "completion"]);
    expect(completeCommand(root, ["d"])).toEqual(["deploy"]);
    expect(completeCommand(root, ["sec"])).toEqual([]);

    // Resolves visible alias `d` and `dep`, excludes hidden `internal`, includes positional enum
    expect(completeCommand(root, ["d", ""])).toEqual(["rollback", "web", "worker"]);
    expect(completeCommand(root, ["dep", "roll"])).toEqual(["rollback"]);

    // Does not descend into hidden command or its alias
    expect(completeCommand(root, ["secret", ""])).toEqual([]);
    expect(completeCommand(root, ["sec", ""])).toEqual([]);
    expect(completeCommand(root, ["deploy", "internal", "--"])).toEqual([]);
    expect(completeCommand(root, ["deploy", "int", "--"])).toEqual([]);
  });

  it("completes flags, valid short aliases, builtins, and --no- negations", () => {
    const root = buildSampleCli();

    // Root flags: -v is claimed by verbose, so --version has no -v duplicate
    expect(completeCommand(root, ["-"])).toEqual([
      "-v",
      "--verbose",
      "-p",
      "--profile",
      "-h",
      "--help",
      "--version",
    ]);

    // Subcommand flags include root flags and omit --version
    expect(completeCommand(root, ["deploy", "--"])).toEqual([
      "--env",
      "--tag",
      "--dry-run",
      "--special",
      "--verbose",
      "--profile",
      "--help",
    ]);

    // Boolean negation when typing --no
    expect(completeCommand(root, ["deploy", "--no"])).toEqual(["--no-dry-run", "--no-verbose"]);

    // Nested subcommand claiming -h omits -h from --help builtin
    expect(completeCommand(root, ["deploy", "rollback", "-"])).toEqual([
      "-h",
      "--help-like",
      "--revision",
      "-v",
      "--verbose",
      "-p",
      "--profile",
      "--help",
    ]);
  });

  it("completes value flags, inline =values, repeatable array element choices, and special chars", () => {
    const root = buildSampleCli();

    // Enum flag value (separate and inline)
    expect(completeCommand(root, ["deploy", "--env", ""])).toEqual(["dev", "staging", "prod"]);
    expect(completeCommand(root, ["deploy", "--env", "s"])).toEqual(["staging"]);
    expect(completeCommand(root, ["deploy", "--env="])).toEqual([
      "--env=dev",
      "--env=staging",
      "--env=prod",
    ]);
    expect(completeCommand(root, ["deploy", "--env=p"])).toEqual(["--env=prod"]);

    // Root option with short alias and space in choice
    expect(completeCommand(root, ["deploy", "-p", ""])).toEqual(["default", "ci", "prod us"]);
    expect(completeCommand(root, ["deploy", "-vp", "p"])).toEqual(["prod us"]);

    // Repeatable array option: element choices on each occurrence
    expect(completeCommand(root, ["deploy", "--tag", ""])).toEqual(["alpha", "beta", "gamma"]);
    expect(completeCommand(root, ["deploy", "--tag", "alpha", "--tag", ""])).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(completeCommand(root, ["deploy", "-t", "alpha", "--tag=b"])).toEqual(["--tag=beta"]);

    // Special characters preserved verbatim
    expect(completeCommand(root, ["deploy", "--special", ""])).toEqual([
      "hello world",
      "a*b",
      "x'y",
      "$HOME",
      "$(id)",
    ]);
  });

  it("stops returning candidates after `--`", () => {
    const root = buildSampleCli();

    expect(completeCommand(root, ["--", ""])).toEqual([]);
    expect(completeCommand(root, ["deploy", "--", "--"])).toEqual([]);
    expect(completeCommand(root, ["deploy", "--env", "--", ""])).toEqual([]);
    // Typing `--` itself (before space) still completes long flags
    expect(completeCommand(root, ["--"])).toContain("--verbose");
  });
});

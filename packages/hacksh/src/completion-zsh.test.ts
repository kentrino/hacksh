import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

const fixturePath = fileURLToPath(new URL("./fixtures/completion-cli.ts", import.meta.url));
const zshCheck = spawnSync("zsh", ["--version"], { encoding: "utf8" });
const hasZsh = zshCheck.status === 0;

async function createCliWrapper(binDir: string, name: string, extraEnv?: Record<string, string>) {
  const wrapperPath = path.join(binDir, name);
  const envExports = Object.entries({ COMPLETION_FIXTURE_NAME: name, ...extraEnv })
    .map(([k, v]) => `export ${k}=${JSON.stringify(v)}`)
    .join("\n");
  const content = [
    "#!/bin/sh",
    envExports,
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixturePath)} "$@"`,
    "",
  ].join("\n");
  await writeFile(wrapperPath, content, "utf8");
  await chmod(wrapperPath, 0o755);
  return wrapperPath;
}

/**
 * Invoke real `zsh` with `fpath` + `compinit`, autoload `_<cli>`, and capture the exact
 * candidate array passed to `compadd -a candidates` (NUL-delimited on stdout).
 */
function runZshCompletion(options: {
  readonly binDir: string;
  readonly xdgDataHome: string;
  readonly homeDir: string;
  readonly cliName: string;
  readonly words: readonly string[];
  readonly prefix: string;
  readonly env?: Record<string, string>;
}): { readonly status: number; readonly candidates: string[]; readonly stderr: string } {
  const script = `
    set -u
    fpath+=("\${XDG_DATA_HOME:-$HOME/.local/share}/hacksh/completions/zsh")
    autoload -Uz compinit
    compinit -i -d "$HOME/.zcompdump"

    compadd() {
      if [[ "\${1:-}" == "-a" && -n "\${2:-}" ]]; then
        local -a items
        items=("\${(@P)2}")
        for item in "\${items[@]}"; do
          printf '%s\\0' "$item"
        done
      fi
    }

    local -a words
    words=("\${(@)argv[2,-2]}")
    local CURRENT=\${#words}
    local PREFIX="\${argv[-1]}"
    local fn="\${_comps[\${argv[1]}]:-}"
    if [[ -z "$fn" ]]; then
      print -u2 -- "missing compdef for \${argv[1]}"
      exit 2
    fi
    "$fn"
  `;
  const result = spawnSync(
    "zsh",
    ["-fc", script, "zsh-test", options.cliName, ...options.words, options.prefix],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${options.binDir}:${process.env.PATH ?? ""}`,
        HOME: options.homeDir,
        XDG_DATA_HOME: options.xdgDataHome,
        ...options.env,
      },
    },
  );
  const raw = result.stdout ?? "";
  const candidates = raw.length === 0 ? [] : raw.slice(0, -1).split("\0");
  return {
    status: result.status ?? 1,
    candidates,
    stderr: result.stderr ?? "",
  };
}

describe.skipIf(!hasZsh)("real zsh shell completion integration", () => {
  it("completes nested subcommands, flags, enums, arrays, aliases, special chars, and stops after --", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "hacksh-zsh-"));
    try {
      const binDir = path.join(temp, "bin");
      const homeDir = path.join(temp, "home");
      const xdgDataHome = path.join(temp, "xdg");
      const runMarker = path.join(temp, "run-marker");
      await Promise.all([
        mkdir(binDir, { recursive: true }),
        mkdir(homeDir, { recursive: true }),
        mkdir(xdgDataHome, { recursive: true }),
      ]);

      const cliBin = await createCliWrapper(binDir, "comp-demo", {
        COMPLETION_FIXTURE_RUN_MARKER: runMarker,
      });

      // Install completion script via CLI
      const install = spawnSync(cliBin, ["completion", "install"], {
        encoding: "utf8",
        env: { ...process.env, HOME: homeDir, XDG_DATA_HOME: xdgDataHome },
      });
      expect(install.status).toBe(0);
      expect(install.stdout).toContain(
        path.join(xdgDataHome, "hacksh", "completions", "zsh", "_comp-demo"),
      );
      await expect(stat(path.join(homeDir, ".zshrc"))).rejects.toThrow();

      // Root subcommands (hidden excluded)
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["deploy", "completion"] });

      // Nested subcommand via visible alias `d`
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", "d", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["rollback"] });

      // Value flag enum
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", "deploy", "--env", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["dev", "staging", "prod"] });

      // Repeatable array option on second occurrence
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", "deploy", "--tag", "alpha", "--tag", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["alpha", "beta", "gamma"] });

      // Spaces and shell special characters preserved verbatim without evaluation
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", "deploy", "--label", ""],
          prefix: "",
        }),
      ).toMatchObject({
        status: 0,
        candidates: ["hello world", "a*b", "x'y", "$HOME", "$(echo pwned)"],
      });

      // Stops after `--`
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", "deploy", "--", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: [] });

      // Updated CLI definition immediately appears WITHOUT reinstalling completion file
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "comp-demo",
          words: ["comp-demo", ""],
          prefix: "",
          env: { COMPLETION_FIXTURE_EXTRA_CMD: "migrate" },
        }),
      ).toMatchObject({ status: 0, candidates: ["deploy", "migrate", "completion"] });

      // `run` was never executed during any completion call
      await expect(stat(runMarker)).rejects.toThrow();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("supports a second CLI without extra shell config and isolates different protocol versions", async () => {
    const temp = await mkdtemp(path.join(tmpdir(), "hacksh-zsh-multi-"));
    try {
      const binDir = path.join(temp, "bin");
      const homeDir = path.join(temp, "home");
      const xdgDataHome = path.join(temp, "xdg");
      await Promise.all([
        mkdir(binDir, { recursive: true }),
        mkdir(homeDir, { recursive: true }),
        mkdir(xdgDataHome, { recursive: true }),
      ]);

      const cliOne = await createCliWrapper(binDir, "cli-one");
      const cliTwo = await createCliWrapper(binDir, "cli-two", {
        COMPLETION_FIXTURE_EXTRA_CMD: "inspect",
      });

      expect(
        spawnSync(cliOne, ["completion", "install"], {
          encoding: "utf8",
          env: { ...process.env, HOME: homeDir, XDG_DATA_HOME: xdgDataHome },
        }).status,
      ).toBe(0);

      expect(
        spawnSync(cliTwo, ["completion", "install"], {
          encoding: "utf8",
          env: { ...process.env, HOME: homeDir, XDG_DATA_HOME: xdgDataHome },
        }).status,
      ).toBe(0);

      // Both CLIs have separate completion files in the shared fpath directory
      const dir = path.join(xdgDataHome, "hacksh", "completions", "zsh");
      expect(await readFile(path.join(dir, "_cli-one"), "utf8")).toContain("#compdef cli-one");
      expect(await readFile(path.join(dir, "_cli-two"), "utf8")).toContain("#compdef cli-two");

      // Both work with the exact same one-time fpath setup
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "cli-one",
          words: ["cli-one", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["deploy", "completion"] });

      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "cli-two",
          words: ["cli-two", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["deploy", "inspect", "completion"] });

      // Simulate a third CLI using a future protocol version (`v2`): fails cleanly with empty candidates
      // and does not break `cli-one` or `cli-two`.
      const cliFuture = await createCliWrapper(binDir, "cli-future");
      const v2Script = spawnSync(cliFuture, ["completion", "zsh"], {
        encoding: "utf8",
      }).stdout.replace("__complete v1 --", "__complete v2 --");
      await writeFile(path.join(dir, "_cli-future"), v2Script, "utf8");

      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "cli-future",
          words: ["cli-future", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 1, candidates: [] });

      // Existing CLIs are completely unaffected
      expect(
        runZshCompletion({
          binDir,
          xdgDataHome,
          homeDir,
          cliName: "cli-one",
          words: ["cli-one", ""],
          prefix: "",
        }),
      ).toMatchObject({ status: 0, candidates: ["deploy", "completion"] });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});

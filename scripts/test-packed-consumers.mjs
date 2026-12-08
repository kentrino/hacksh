import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import {
  consumerSource,
  testingConsumerSource,
  typeConsumerSource,
} from "./packed-consumer-sources.mjs";

const repository = resolve(import.meta.dirname, "..");
const temporaryRoot = await mkdtemp(join(tmpdir(), "hacksh-packed-consumers-"));

function run(command, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const startedAt = Date.now();
    const child = spawn(command, args, {
      cwd: options.cwd ?? repository,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    const timeout = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (timeout) clearTimeout(timeout);
      resolveRun({ code, stdout, stderr, timedOut, durationMs: Date.now() - startedAt });
    });
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function verifyTestingConsumer(label, command, args, options) {
  const result = await run(command, [...args, "testing-consumer.mjs"], options);
  assert(
    result.code === 0 && result.stdout.includes("testing-consumer-ok"),
    `${label}: hacksh/testing failed (${result.code})\n${result.stdout}${result.stderr}`,
  );
}

function runtimeEnvironment(base, overrides = {}) {
  const environment = { ...base };
  for (const key of ["CI", "NO_COLOR"]) delete environment[key];
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete environment[key];
    else environment[key] = value;
  }
  return environment;
}

async function runChecked(command, args, options) {
  const result = await run(command, args, options);
  assert(
    result.code === 0,
    `${command} ${args.join(" ")} failed (${result.code})\n${result.stdout}${result.stderr}`,
  );
  return result;
}

async function verifyConsumer(label, execute) {
  const phaseTwoBehavior = await execute([
    "visible",
    "--no-enabled",
    "-Qowner/repo",
    "one",
    "two",
    "--unknown=value",
    "--",
    "--help",
  ]);
  assert(
    phaseTwoBehavior.code === 0,
    `${label}: visible behavior command exited ${phaseTwoBehavior.code}\n${phaseTwoBehavior.stdout}${phaseTwoBehavior.stderr}`,
  );
  assert(
    phaseTwoBehavior.stdout.trim() ===
      JSON.stringify({
        args: { enabled: false, repo: "owner/repo", positionals: ["ONE", "TWO"] },
        rawArgs: {
          argv: ["--no-enabled", "-Qowner/repo", "one", "two", "--unknown=value", "--", "--help"],
          unknown: ["--unknown=value"],
          passthrough: ["--help"],
        },
      }),
    `${label}: unexpected visible behavior output: ${phaseTwoBehavior.stdout}${phaseTwoBehavior.stderr}`,
  );

  const equals = await execute(["visible", "--repo=equal/repo"]);
  assert(equals.code === 0, `${label}: equals command exited ${equals.code}`);
  assert(
    JSON.parse(equals.stdout).args.repo === "equal/repo" &&
      JSON.parse(equals.stdout).args.positionals.length === 0,
    `${label}: equals value or empty variadic was not parsed`,
  );

  const inlineBoolean = await execute(["visible", "--enabled=false"]);
  assert(inlineBoolean.code === 0, `${label}: inline boolean exited ${inlineBoolean.code}`);
  assert(
    JSON.parse(inlineBoolean.stdout).args.enabled === false,
    `${label}: inline boolean false was not parsed`,
  );

  const invalidInlineBoolean = await execute(["visible", "--no-enabled=false"]);
  assert(
    invalidInlineBoolean.code === 2 && invalidInlineBoolean.stderr.includes("--no-enabled:"),
    `${label}: valued negation was not rejected`,
  );

  const missing = await execute(["visible", "--repo"]);
  assert(missing.code === 2, `${label}: missing value exited ${missing.code}`);
  assert(missing.stderr.includes("--repo: requires a value"), `${label}: missing error absent`);
  assert(
    missing.stderr.includes("◆  Public command (visible)") &&
      missing.stderr.includes("USAGE packed-consumer visible"),
    `${label}: visible usage absent: ${missing.stderr}`,
  );

  const version = await execute(["--version"]);
  assert(version.code === 0 && version.stdout.trim() === "●  1.2.3", `${label}: version failed`);

  const parentHelp = await execute(["--help"]);
  assert(parentHelp.code === 0, `${label}: parent help exited ${parentHelp.code}`);
  assert(
    parentHelp.stdout.includes("◆  packed-consumer v1.2.3") &&
      parentHelp.stdout.includes("USAGE packed-consumer [OPTIONS] <COMMAND>") &&
      parentHelp.stdout.includes("visible  Public command") &&
      !parentHelp.stdout.includes("zod-hidden") &&
      !parentHelp.stdout.includes("mini-hidden") &&
      !parentHelp.stdout.includes("Internal zod"),
    `${label}: parent help did not suppress hidden commands: ${parentHelp.stdout}`,
  );
  assert(parentHelp.stderr === "", `${label}: parent help wrote to stderr`);

  for (const [commandName, flavor] of [
    ["zod-hidden", "zod"],
    ["mini-hidden", "zod/mini"],
  ]) {
    const executed = await execute([commandName, "--mode=safe", "--enabled=false"]);
    assert(
      executed.code === 0,
      `${label}: ${commandName} exited ${executed.code}\n${executed.stdout}${executed.stderr}`,
    );
    assert(
      executed.stdout.trim() === JSON.stringify({ flavor, args: { mode: "safe", enabled: false } }),
      `${label}: ${commandName} did not execute by name: ${executed.stdout}${executed.stderr}`,
    );

    const directHelp = await execute([commandName, "--help"]);
    assert(directHelp.code === 0, `${label}: ${commandName} help exited ${directHelp.code}`);
    assert(
      directHelp.stdout.includes(`◆  Internal ${flavor} command (${commandName})`) &&
        directHelp.stdout.includes(`USAGE packed-consumer ${commandName} [OPTIONS]`) &&
        directHelp.stdout.includes("--mode=<MODE>  Execution mode (Choices: fast, safe)") &&
        directHelp.stdout.includes("--[no-]enabled  Enable feature (Default: true)"),
      `${label}: ${commandName} direct help was unavailable: ${directHelp.stdout}`,
    );
    assert(directHelp.stderr === "", `${label}: ${commandName} help wrote to stderr`);
  }

  const unknown = await execute(["missing"]);
  assert(unknown.code === 2, `${label}: unknown command exited ${unknown.code}`);
  assert(
    unknown.stderr.includes("Unknown command `missing`") &&
      unknown.stderr.includes("◆  packed-consumer v1.2.3") &&
      unknown.stderr.includes("visible  Public command") &&
      !unknown.stderr.includes("zod-hidden") &&
      !unknown.stderr.includes("mini-hidden") &&
      !unknown.stderr.includes("Internal zod"),
    `${label}: unknown-command usage exposed hidden commands: ${unknown.stderr}`,
  );

  const ansi = `${String.fromCharCode(27)}[`;
  for (const environmentName of ["NO_COLOR", "CI"]) {
    const plainHelp = await execute(["--help"], { [environmentName]: "0" });
    assert(plainHelp.code === 0, `${label}: ${environmentName} help exited ${plainHelp.code}`);
    assert(
      plainHelp.stdout.includes("USAGE packed-consumer") &&
        !plainHelp.stdout.includes(ansi) &&
        !plainHelp.stdout.includes('{"type":'),
      `${label}: ${environmentName}=0 help was not clean text: ${plainHelp.stdout}`,
    );
  }

  for (const commandName of ["terminal-zod", "terminal-mini"]) {
    const args = [
      commandName,
      "--target",
      "production",
      "--json",
      "--output",
      "application",
      "--log-format",
      "application",
    ];
    const pretty = await execute(args, { NO_COLOR: "0" });
    assert(pretty.code === 0, `${label}: ${commandName} pretty run exited ${pretty.code}`);
    assert(pretty.stdout === "", `${label}: pretty logs reached stdout: ${pretty.stdout}`);
    for (const message of ["info", "step", "success", "warning", "error", "fatal"]) {
      assert(pretty.stderr.includes(message), `${label}: pretty stderr omitted ${message}`);
    }
    for (const message of ["trace production", "debug production"]) {
      assert(!pretty.stderr.includes(message), `${label}: pretty stderr included ${message}`);
    }
    assert(
      !pretty.stdout.includes(ansi) && !pretty.stderr.includes(ansi),
      `${label}: non-empty NO_COLOR did not disable color on both streams`,
    );

    const ci = await execute(args, { CI: "1" });
    assert(ci.code === 0, `${label}: ${commandName} CI run exited ${ci.code}`);
    assert(ci.stdout === "", `${label}: CI logs reached stdout: ${ci.stdout}`);
    for (const message of ["info", "step", "success", "warning", "error", "fatal"]) {
      assert(ci.stderr.includes(message), `${label}: CI stderr omitted ${message}`);
    }
    for (const message of ["trace production", "debug production"]) {
      assert(!ci.stderr.includes(message), `${label}: CI stderr included ${message}`);
    }
    assert(
      !ci.stderr.includes(ansi) && !ci.stderr.includes('{"type":'),
      `${label}: CI output was colored or NDJSON: ${ci.stderr}`,
    );

    const help = await execute([commandName, "--help"], { CI: "1" });
    assert(
      help.code === 0 &&
        help.stderr === "" &&
        help.stdout.includes(`USAGE packed-consumer ${commandName}`) &&
        !help.stdout.includes(ansi) &&
        !help.stdout.includes('{"type":'),
      `${label}: ${commandName} CI help failed: ${help.stdout}${help.stderr}`,
    );

    const validation = await execute([commandName], { CI: "1" });
    assert(
      validation.code === 2 &&
        validation.stdout === "" &&
        validation.stderr.includes("--target") &&
        validation.stderr.includes("USAGE") &&
        !validation.stderr.includes('{"type":'),
      `${label}: ${commandName} CI validation failed: ${validation.stderr}`,
    );

    const runtime = await execute([commandName, "--target", "explode"], { CI: "1" });
    assert(
      runtime.code === 1 &&
        runtime.stderr.includes("runtime exploded") &&
        runtime.stderr.includes("E_RUNTIME") &&
        !runtime.stderr.includes('{"type":'),
      `${label}: ${commandName} CI runtime error failed: ${runtime.stderr}`,
    );
  }

  const unexpected = await execute(["__unexpected-error__"], { CI: "1" });
  assert(
    unexpected.code === 1 &&
      unexpected.stdout === "" &&
      unexpected.stderr.includes("unexpected consumer bug") &&
      !unexpected.stderr.includes("TypeError: unexpected consumer bug") &&
      !unexpected.stderr.includes("UNEXPECTED_ON_ERROR") &&
      !unexpected.stderr.includes("unexpected error did not exit") &&
      !unexpected.stderr.split("\n").some((line) => line.startsWith('{"type":')),
    `${label}: unexpected TypeError was not reported as a formatted error: ${unexpected.stdout}${unexpected.stderr}`,
  );

  const ciVersion = await execute(["--version"], { CI: "1" });
  assert(
    ciVersion.code === 0 &&
      ciVersion.stdout.includes("1.2.3") &&
      !ciVersion.stdout.includes(ansi) &&
      !ciVersion.stdout.includes('{"type":'),
    `${label}: CI version was not clean text: ${ciVersion.stdout}`,
  );

  const ciUnknown = await execute(["missing"], { CI: "1" });
  assert(
    ciUnknown.code === 2 &&
      ciUnknown.stderr.includes("Unknown command `missing`") &&
      !ciUnknown.stderr.includes('{"type":'),
    `${label}: CI unknown-command error was not text: ${ciUnknown.stderr}`,
  );

  const prompt = await execute(["prompt"], { CI: "1" }, { timeoutMs: 2_000 });
  assert(!prompt.timedOut, `${label}: noninteractive prompt waited past its deadline`);
  assert(
    prompt.code === 1 &&
      prompt.stderr.includes("non-interactive") &&
      prompt.stderr.includes("Environment") &&
      prompt.stderr.includes("staging") &&
      prompt.stderr.includes("production") &&
      !prompt.stderr.includes('{"type":'),
    `${label}: noninteractive prompt was not identified: ${prompt.stderr}`,
  );

  const customPrinter = await execute(["__custom-printer__"], { CI: "1" });
  assert(
    customPrinter.code === 0 &&
      customPrinter.stdout.includes("log:noted") &&
      customPrinter.stdout.includes('json:{"ok":true}') &&
      !customPrinter.stdout.includes('{"type":'),
    `${label}: custom printer did not receive typed events: ${customPrinter.stdout}${customPrinter.stderr}`,
  );

  const executed = await execute(["exec"], {}, { spawnsChildren: true });
  assert(
    executed.code === 0 &&
      executed.stdout.trim() ===
        JSON.stringify({
          echoed: ["with space", "$HOME", ";|*", 'quo"te', ""],
          status: "failed",
          reason: "exit-code",
          exitCode: 3,
        }),
    `${label}: context exec did not capture output or report the exit code: ${executed.stdout}${executed.stderr}`,
  );

  const execFailure = await execute(["exec-fail"], { CI: "1" }, { spawnsChildren: true });
  assert(
    execFailure.code === 1 &&
      execFailure.stderr.includes("$") &&
      execFailure.stderr.includes("exit code 3") &&
      !execFailure.stderr.includes('{"type":'),
    `${label}: rejected exec was not reported as text: ${execFailure.stdout}${execFailure.stderr}`,
  );

  const execShow = await execute(["exec-show"], { CI: "1" }, { spawnsChildren: true });
  assert(
    execShow.code === 0 &&
      execShow.stdout === "" &&
      execShow.stderr.includes("$") &&
      !execShow.stderr.split("\n").some((line) => line.trim() === "captured-marker") &&
      !execShow.stderr.includes('{"type":'),
    `${label}: exec display did not emit a start line without child output: ${execShow.stdout}${execShow.stderr}`,
  );

  const execQuiet = await execute(["exec-quiet"], { CI: "1" }, { spawnsChildren: true });
  assert(
    execQuiet.code === 0 && execQuiet.stdout === "" && execQuiet.stderr === "",
    `${label}: display:false still emitted output: ${execQuiet.stdout}${execQuiet.stderr}`,
  );

  const execRedact = await execute(["exec-redact"], { CI: "1" }, { spawnsChildren: true });
  assert(
    execRedact.code === 0 &&
      execRedact.stderr.includes("***") &&
      !execRedact.stdout.includes("super-secret-value") &&
      !execRedact.stderr.includes("super-secret-value"),
    `${label}: redact did not mask the command: ${execRedact.stdout}${execRedact.stderr}`,
  );

  const execInherit = await execute(
    ["exec-inherit"],
    { CI: "1", NO_COLOR: "1" },
    { spawnsChildren: true },
  );
  assert(
    execInherit.code === 0 && execInherit.stdout.includes("INHERITED-OUT"),
    `${label}: inherited stdout did not reach the consumer under CI: ${execInherit.stdout}${execInherit.stderr}`,
  );

  const execInteractive = await execute(
    ["exec-interactive"],
    { CI: "1" },
    { spawnsChildren: true },
  );
  assert(
    execInteractive.code === 1 &&
      execInteractive.stderr.includes("interactive terminal") &&
      !execInteractive.stdout.includes("CHILD-RAN") &&
      !execInteractive.stderr.includes("CHILD-RAN"),
    `${label}: non-interactive exec was not refused before the child ran: ${execInteractive.stdout}${execInteractive.stderr}`,
  );

  const execDryRun = await execute(
    ["exec-dry-run"],
    { CI: "1", NO_COLOR: "1" },
    { spawnsChildren: true },
  );
  const dryBody = JSON.parse(execDryRun.stdout);
  assert(
    execDryRun.code === 0 &&
      dryBody.branch === "skip" &&
      dryBody.fetchReason === "exit-code" &&
      dryBody.fetchExit === 2 &&
      dryBody.fetchStdout === "state" &&
      dryBody.skipped.status === "skipped" &&
      dryBody.skipped.stdout === undefined &&
      dryBody.skipped.stderr === undefined &&
      dryBody.skipped.exitCode === undefined &&
      dryBody.changed === false &&
      execDryRun.stderr.includes("$  ") &&
      execDryRun.stderr.includes("#  ") &&
      !execDryRun.stderr.includes("interactive terminal") &&
      !execDryRun.stderr.includes('{"type":'),
    `${label}: dry-run did not skip only the later call: ${execDryRun.stdout}${execDryRun.stderr}`,
  );

  const standalonePretty = await execute(["__standalone-help__"]);
  assert(
    standalonePretty.code === 0 &&
      standalonePretty.stdout.includes("USAGE packed-consumer") &&
      !standalonePretty.stdout.includes(ansi),
    `${label}: standalone help did not use the explicit pretty printer`,
  );
}

let registry;
try {
  const configuredNode = process.env.HACKSH_MINIMUM_NODE;
  assert(
    !configuredNode || isAbsolute(configuredNode),
    "HACKSH_MINIMUM_NODE must be an absolute path to a Node 22.18.0 executable",
  );
  const minimumNodeExecutable = configuredNode ?? process.execPath;
  const minimumNode = await run(minimumNodeExecutable, ["--version"]);
  assert(
    minimumNode.code === 0 && minimumNode.stdout.trim() === "v22.18.0",
    `Packed consumer tests require Node 22.18.0, got ${minimumNode.stdout.trim() || minimumNode.stderr.trim() || `exit ${minimumNode.code}`}. Run pnpm under Node 22.18.0 or set HACKSH_MINIMUM_NODE=/absolute/path/to/node.`,
  );
  const minimumNodeEnvironment = {
    ...process.env,
    PATH: [dirname(minimumNodeExecutable), process.env.PATH].filter(Boolean).join(delimiter),
  };
  const packDirectory = join(temporaryRoot, "pack");
  await mkdir(packDirectory);
  await runChecked("pnpm", ["build"]);
  await runChecked("pnpm", ["pack", "--pack-destination", packDirectory]);
  const archiveName = (await readdir(packDirectory)).find((name) => name.endsWith(".tgz"));
  assert(archiveName, "pnpm pack did not produce a tarball");
  const archivePath = join(packDirectory, archiveName);

  const nodeDirectory = join(temporaryRoot, "node");
  await mkdir(nodeDirectory);
  await writeFile(join(nodeDirectory, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(nodeDirectory, "consumer.mjs"), consumerSource("zod", "zod/mini", "hacksh"));
  await writeFile(join(nodeDirectory, "testing-consumer.mjs"), testingConsumerSource("hacksh"));
  await writeFile(join(nodeDirectory, "consumer-types.ts"), typeConsumerSource());
  await runChecked(
    "npm",
    ["install", "--ignore-scripts", "--no-package-lock", archivePath, "zod@^4"],
    { cwd: nodeDirectory, env: minimumNodeEnvironment },
  );
  await runChecked(
    "pnpm",
    [
      "exec",
      "tsc",
      "--noEmit",
      "--ignoreConfig",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ES2023",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      join(nodeDirectory, "consumer-types.ts"),
    ],
    { cwd: repository },
  );
  await verifyConsumer("Node 22.18.0", (args, environment = {}, executionOptions = {}) =>
    run(minimumNodeExecutable, ["consumer.mjs", ...args], {
      ...executionOptions,
      cwd: nodeDirectory,
      env: runtimeEnvironment(minimumNodeEnvironment, environment),
    }),
  );
  await verifyTestingConsumer("Node 22.18.0", minimumNodeExecutable, [], {
    cwd: nodeDirectory,
    env: minimumNodeEnvironment,
  });
  const hostNode = await run(process.execPath, ["--version"]);
  assert(hostNode.code === 0, `Host Node failed: ${hostNode.stderr}`);
  const hostNodeEnvironment = {
    ...process.env,
    PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
  };
  await verifyConsumer(
    `Node ${hostNode.stdout.trim()}`,
    (args, environment = {}, executionOptions = {}) =>
      run(process.execPath, ["consumer.mjs", ...args], {
        ...executionOptions,
        cwd: nodeDirectory,
        env: runtimeEnvironment(hostNodeEnvironment, environment),
      }),
  );
  await verifyTestingConsumer(`Node ${hostNode.stdout.trim()}`, process.execPath, [], {
    cwd: nodeDirectory,
    env: hostNodeEnvironment,
  });

  const packageJson = JSON.parse(await readFile(join(repository, "package.json"), "utf8"));
  const archive = await readFile(archivePath);
  registry = createServer(async (request, response) => {
    const port = registry.address().port;
    if (request.url === "/hacksh") {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          name: "hacksh",
          "dist-tags": { latest: packageJson.version },
          versions: {
            [packageJson.version]: {
              name: "hacksh",
              version: packageJson.version,
              type: "module",
              exports: packageJson.exports,
              peerDependencies: packageJson.peerDependencies,
              dist: {
                tarball: `http://127.0.0.1:${port}/hacksh/-/${archiveName}`,
              },
            },
          },
        }),
      );
      return;
    }
    if (request.url === `/hacksh/-/${archiveName}`) {
      response.setHeader("content-type", "application/octet-stream");
      response.end(archive);
      return;
    }
    const upstream = await fetch(`https://registry.npmjs.org${request.url}`);
    response.statusCode = upstream.status;
    response.setHeader(
      "content-type",
      upstream.headers.get("content-type") ?? "application/octet-stream",
    );
    response.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await new Promise((resolveListen) => registry.listen(0, "127.0.0.1", resolveListen));

  const denoDirectory = join(temporaryRoot, "deno");
  await mkdir(denoDirectory);
  await writeFile(
    join(denoDirectory, "consumer.mjs"),
    consumerSource("npm:zod@4", "npm:zod@4/mini", `npm:hacksh@${packageJson.version}`),
  );
  const registryUrl = `http://127.0.0.1:${registry.address().port}/`;
  const denoEnvironment = {
    ...process.env,
    DENO_DIR: join(denoDirectory, "cache"),
    NPM_CONFIG_REGISTRY: registryUrl,
  };
  const deniedEnvironment = await run(
    "deno",
    ["run", "--node-modules-dir=auto", "consumer.mjs", "--help"],
    { cwd: denoDirectory, env: runtimeEnvironment(denoEnvironment) },
  );
  assert(
    deniedEnvironment.code === 0 && deniedEnvironment.stdout.includes("USAGE packed-consumer"),
    `Deno without environment permission failed: ${deniedEnvironment.stdout}${deniedEnvironment.stderr}`,
  );
  await verifyConsumer("Deno", (args, environment = {}, executionOptions = {}) =>
    run(
      "deno",
      [
        "run",
        "--allow-run",
        // Deno's node:child_process reads the whole environment for every spawn.
        executionOptions.spawnsChildren ? "--allow-env" : "--allow-env=CI,NO_COLOR",
        "--node-modules-dir=auto",
        "consumer.mjs",
        ...args,
      ],
      {
        ...executionOptions,
        cwd: denoDirectory,
        env: runtimeEnvironment(denoEnvironment, environment),
      },
    ),
  );
  await writeFile(
    join(denoDirectory, "testing-consumer.mjs"),
    testingConsumerSource(`npm:hacksh@${packageJson.version}`),
  );
  await verifyTestingConsumer("Deno", "deno", ["run", "--node-modules-dir=auto"], {
    cwd: denoDirectory,
    env: denoEnvironment,
  });

  console.log(`Packed consumers passed: Node 22.18.0, host ${hostNode.stdout.trim()}, and Deno`);
} finally {
  if (registry) await new Promise((resolveClose) => registry.close(resolveClose));
  await rm(temporaryRoot, { recursive: true, force: true });
}

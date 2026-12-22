#!/usr/bin/env bash
set -euo pipefail

repo_root=$(pwd)
project=$(mktemp -d)
bin_consumer=$(mktemp -d)
trap 'rm -rf "$project" "$bin_consumer"' EXIT

pnpm build
pnpm --filter hacksh pack --pack-destination "$project"
mv "$project"/hacksh-*.tgz "$project/hacksh.tgz"

# Keep catalog versions and compiler settings, but resolve hacksh from the tarball.
cp pnpm-workspace.yaml "$project/"
mkdir "$project/examples"
# examples/tsconfig.json aliases hacksh to source, bypassing the installed declarations.
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const root = JSON.parse(readFileSync("tsconfig.json", "utf8"));
  writeFileSync(
    process.argv[1],
    JSON.stringify({ compilerOptions: root.compilerOptions, include: ["src"], exclude: ["node_modules"] }, null, 2) + "\n",
  );
' "$project/examples/tsconfig.json"
cp -R examples/{package.json,src,features.config.json} "$project/examples/"
mkdir -p "$project/examples/packable-cli"
cp -R examples/packable-cli/{package.json,bin,src,test} "$project/examples/packable-cli/"
# The PTY driver lives outside the consumer package, just as in the workspace.
mkdir -p "$project/scripts/test-support"
cp scripts/test-support/terminal.ts "$project/scripts/test-support/"
cat > "$project/package.json" <<'JSON'
{
  "private": true,
  "type": "module",
  "devDependencies": {
    "@types/node": "catalog:",
    "@xterm/headless": "catalog:",
    "node-pty": "catalog:",
    "vite-plus": "catalog:"
  }
}
JSON
cd "$project/examples"
npm pkg set 'dependencies.hacksh=file:../hacksh.tgz'
# Resolve like a new consumer. The repository lockfile links hacksh to the workspace package.
pnpm install --no-frozen-lockfile
test -d node_modules/hacksh/dist
test -f node_modules/hacksh/dist/context.js
test -f node_modules/hacksh/dist/context.d.ts
test -f node_modules/hacksh/README.md
test -f node_modules/hacksh/LICENSE
# skipLibCheck can hide unresolved internal imports in bundled declarations.
if grep -r -n --include='*.js' --include='*.d.ts' -E "(from|import|require)[[:space:](]*['\"]@hacksh/" node_modules/hacksh/dist/; then
  echo "Internal package reference in published files" >&2
  exit 1
fi
# Non-interactive bundles must not statically import ink or react.
if grep -r -n --include='*.js' --exclude='interactive-*.js' -E "(from|import|require)[[:space:](]*['\"](ink|react)(/|['\"])" node_modules/hacksh/dist/; then
  echo "Unexpected ink/react import in non-interactive bundle" >&2
  exit 1
fi
cat > src/standalone-ui.ts <<'TS'
import assert from "node:assert/strict";
import { HackshError, defineCommand, runMain } from "hacksh";
import { createUI, plain, pretty, type UI } from "hacksh/ui";
import { createPlainPrinter } from "hacksh/printer";
const options = { signal: new AbortController().signal, category: ["demo"] };
const ui: UI = pretty(options);
const custom = createUI({ ...options, printer: createPlainPrinter() });
await custom.flush();
assert.equal(ui.capabilities.rich, false);
try {
  const task = ui.task("parent");
  task.task("child").skip();
  task.success();
  await ui.raw("raw text\n");
  ui.notice({ title: "diagnostic", tone: "warning" });
  await assert.rejects(ui.prompt.confirm({ message: "Continue?" }), (error: unknown) =>
    error instanceof HackshError && error.detail.kind === "prompt" && error.detail.reason === "non-interactive"
  );
  ui.logger.info("ready");
  ui.output.println(await ui.wait(() => "done", { message: "working" }));
} finally {
  await ui.flush();
}
const command = defineCommand({
  name: "demo",
  async run({ wait, output }) {
    output.println(await wait(() => "bound", { message: "testing" }));
  },
});
for (const renderer of [plain(options), ui]) await runMain(command, { ui: renderer, argv: [] });
TS
node src/standalone-ui.ts </dev/null >ui.out 2>ui.err
grep -qx done ui.out
grep -qx "raw text" ui.out
grep -q diagnostic ui.err
grep -q skipped ui.err
test "$(grep -cx bound ui.out)" = 2
grep -q ready ui.err
cat > src/standalone-logging.ts <<'TS'
import { logger, createPlainLogPrinter, createPrettyLogPrinter, createLogger, type LogPrinter, type LogRecord } from "hacksh/logging";
for(const printer of [createPlainLogPrinter({color:false}),createPrettyLogPrinter({color:false})]){
  const standalone=logger({printer});
  standalone.info("standalone");
  await standalone.flush();
}
const records: LogRecord[] = [];
const printer: LogPrinter = { print({ record }) { records.push(record); } };
const log = createLogger(printer);
const result: number = await log.step("compute", async () => 42);
log.info("Done", { result });
await log.flush();
TS
node src/standalone-logging.ts </dev/null 2> standalone.log
test "$(grep -c standalone standalone.log)" = 2
pnpm exec tsc --noEmit
pnpm test src
# Verify packed HackshError narrowing, shared constructor identity, shared execution context,
# argument parsing, exit codes, and structured event contracts across entry points.
node --input-type=module -e '
  import assert from "node:assert/strict";
  import { z } from "zod";
  import * as mini from "zod/mini";
  import {
    defineCommand,
    describeCommandTree,
    explainCommand,
    getContext as getMainContext,
    HackshError,
    parseArgs,
    runCommand,
    summarizeUsage,
    withContext,
  } from "hacksh";
  import * as contextEntry from "hacksh/context";
  import { createPlainPrinter, eventStream } from "hacksh/printer";
  import { runTestCommand } from "hacksh/testing";
  import { createLogger } from "hacksh/logging";

  const records = [];
  const log = createLogger({ async print({ record }) { records.push(record); } });
  const api = log.group("API");
  await api.step("build", () => api.info("compiled"));
  await log.flush();
  assert.deepEqual(records.map(r => r.branch?.type ?? r.message), ["group", "step-start", "compiled", "step-end"]);

  const { getContext: getSubpathContext } = contextEntry;
  assert.deepEqual(Object.keys(contextEntry).sort(), ["getContext", "withContext"]);

  const cli = defineCommand({
    name: "packed-check",
    version: "1.0.0",
    args: z.object({
      dryRun: z.boolean().default(false),
    }),
    subCommands: {
      ok: defineCommand({
        args: z.object({
          positionals: z.tuple([z.string().meta({ title: "TARGET" })]),
          retries: z.coerce.number().int().default(1),
        }),
        run({ args, rootArgs, logger, output, rawArgs }) {
          logger.info("Target {target}", { target: args.positionals[0] });
          output.json({
            target: args.positionals[0],
            retries: args.retries,
            dryRun: rootArgs.dryRun,
            passthrough: rawArgs.passthrough,
          });
        },
      }),
      fail: defineCommand({
        run() {
          throw new HackshError("boom");
        },
      }),
    },
  });

  // Machine-readable summaries and trees omit schemaVersion.
  const summary = summarizeUsage(cli);
  assert.equal("schemaVersion" in summary, false);
  const tree = describeCommandTree(cli);
  assert.equal("schemaVersion" in tree, false);
  assert.equal(tree.name, "packed-check");

  // Standalone parseArgs contract: kebab-case, negation, env precedence, passthrough, and zod/mini.
  const parsedArgs = await parseArgs(
    cli,
    ["--no-dry-run", "--", "--extra"],
    { env: { PACKED_CHECK_DRY_RUN: "true" } },
  );
  assert.deepEqual(parsedArgs.args, { dryRun: false });
  assert.deepEqual(parsedArgs.rawArgs.passthrough, ["--extra"]);

  const miniCmd = defineCommand({
    name: "mini-check",
    args: mini.object({ count: mini.coerce.number() }),
    run: () => 0,
  });
  const miniParsed = await parseArgs(miniCmd, ["--count", "4"]);
  assert.deepEqual(miniParsed.args, { count: 4 });

  // Structured usage, validation, and domain error contracts + exit codes.
  const missingCmd = await runTestCommand(cli, []);
  assert.equal(missingCmd.exitCode, 2);
  assert.ok(missingCmd.error instanceof HackshError);
  assert.equal(missingCmd.error.detail.kind, "usage");
  assert.equal(missingCmd.error.detail.reason, "missing-command");

  const missing = await runTestCommand(cli, ["unknown"]);
  assert.equal(missing.exitCode, 2);
  assert.ok(missing.error instanceof HackshError, "testing entry point shares HackshError");
  assert.equal(missing.error.detail.kind, "usage");
  assert.equal(missing.error.detail.reason, "unknown-command");

  const invalid = await runTestCommand(cli, ["ok", "prod", "--retries", "abc"]);
  assert.equal(invalid.exitCode, 2);
  assert.ok(invalid.error instanceof HackshError);
  assert.equal(invalid.error.detail.kind, "validation");
  assert.equal(invalid.error.detail.issues[0]?.reason, "invalid-value");
  assert.equal(invalid.error.detail.issues[0]?.option, "retries");
  const errEvent = invalid.events.find((e) => e.type === "error");
  assert.equal(errEvent?.error.kind, "validation");
  assert.equal(eventStream(errEvent), "stderr");

  const domainFail = await runTestCommand(cli, ["fail"]);
  assert.equal(domainFail.exitCode, 1);
  assert.equal(domainFail.error?.detail.kind, "error");

  // Structured events, stream routing, and no schemaVersion on events or logs.
  const okRun = await runTestCommand(cli, ["--dry-run", "ok", "prod", "--", "raw"]);
  assert.equal(okRun.exitCode, 0);
  for (const event of okRun.events) {
    assert.equal("schemaVersion" in event, false);
  }
  const logEvent = okRun.events.find((e) => e.type === "log");
  assert.equal(eventStream(logEvent), "stderr");
  assert.equal("schemaVersion" in logEvent.record, false);
  assert.deepEqual(logEvent.record.category, ["packed-check", "ok"]);
  const outputEvent = okRun.events.find((e) => e.type === "output" && e.kind === "json");
  assert.equal(eventStream(outputEvent), "stdout");
  assert.deepEqual(outputEvent.data, {
    target: "prod",
    retries: 1,
    dryRun: true,
    passthrough: ["raw"],
  });

  const versionRun = await runTestCommand(cli, ["--version"]);
  assert.equal(versionRun.exitCode, 0);
  const versionEvent = versionRun.events.find((e) => e.type === "version");
  assert.equal(versionEvent?.version, "1.0.0");
  assert.equal(eventStream(versionEvent), "stdout");

  const explanation = await explainCommand(cli, ["ok", "prod"], { env: {} });
  assert.equal(explanation.ok, true);

  let sharedInsideRun = false;
  let sharedInsideWith = false;
  const ctxCli = defineCommand({
    name: "ctx-check",
    async run(ctx) {
      const fromMain = getMainContext();
      const fromSubpath = getSubpathContext();
      sharedInsideRun =
        fromMain === fromSubpath &&
        fromSubpath.logger === ctx.logger &&
        fromSubpath.signal === ctx.signal &&
        fromSubpath.exec === ctx.exec &&
        fromSubpath.wait === ctx.wait;
      const childLogger = ctx.logger.getChild("sub");
      await withContext({ logger: childLogger }, async () => {
        sharedInsideWith =
          getMainContext().logger === childLogger && getSubpathContext().logger === childLogger;
      });
    },
  });
  assert.equal(await runCommand(ctxCli, []), 0);
  assert.ok(sharedInsideRun, "hacksh and hacksh/context share the same invocation context");
  assert.ok(sharedInsideWith, "withContext propagates across hacksh and hacksh/context");

  const fallback = getSubpathContext();
  assert.equal(fallback.signal.aborted, false);
  fallback.logger.info("silent fallback");

  const stdout = [];
  const pretty = createPlainPrinter({
    color: false,
    stdout: { write: (chunk) => stdout.push(chunk) },
    stderr: { write: () => {} },
  });
  const exitErr = new HackshError("stopped", { kind: "exit", exitCode: 7 });
  await pretty.print({ type: "output", kind: "json", data: exitErr });
  const parsed = JSON.parse(stdout.join(""));
  assert.equal(parsed.kind, "exit", "printer entry point shares HackshError");
  assert.equal(parsed.exitCode, 7);
'
# Exercise native Node TypeScript loading and stream routing without snapshotting text.
for cli in features preview; do
  node "src/$cli.ts" --help > /dev/null
done
node src/preview.ts dashboard > artwork.txt 2> diagnostics.txt
grep -q '[░▒▓█]' artwork.txt
grep -q 'Column ' diagnostics.txt
if grep -q 'Column ' artwork.txt || grep -q '[░▒▓█]' diagnostics.txt; then
  echo "Dashboard mixed artwork and diagnostics" >&2
  exit 1
fi

# Pack the minimal CLI example and verify its installed bin in an isolated outside project.
node --input-type=module -e '
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  const hackshPkg = JSON.parse(readFileSync(process.argv[1], "utf8"));
  const examplePkg = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const range = examplePkg.dependencies?.hacksh;
  assert.equal(typeof range, "string", "packable-cli must declare hacksh dependency");
  const match = /^\^?(\d+)\.(\d+)\.(\d+)$/.exec(range);
  assert.ok(match, `Expected exact or caret semver range for hacksh, got: ${range}`);
  const [maj, min, pat] = hackshPkg.version.split(".").map(Number);
  const [rMaj, rMin, rPat] = match.slice(1).map(Number);
  const satisfies =
    rMaj === 0
      ? maj === 0 && min === rMin && pat >= rPat
      : maj === rMaj && (min > rMin || (min === rMin && pat >= rPat));
  assert.ok(
    satisfies,
    `packable-cli hacksh range (${range}) does not match packages/hacksh version (${hackshPkg.version})`,
  );
' "$repo_root/packages/hacksh/package.json" "$repo_root/examples/packable-cli/package.json"

pnpm --dir "$repo_root/examples/packable-cli" pack --pack-destination "$bin_consumer"
mv "$bin_consumer"/hacksh-greet-*.tgz "$bin_consumer/hacksh-greet.tgz"
cp "$project/hacksh.tgz" "$bin_consumer/hacksh.tgz"

tar_list=$(tar -tzf "$bin_consumer/hacksh-greet.tgz")
printf '%s\n' "$tar_list" | grep -q '^package/bin/hacksh-greet.js$'
printf '%s\n' "$tar_list" | grep -q '^package/src/command.js$'
if printf '%s\n' "$tar_list" | grep -q '^package/test/'; then
  echo "Packed CLI tarball unexpectedly included test files" >&2
  exit 1
fi

cat > "$bin_consumer/package.json" <<'JSON'
{
  "name": "packable-cli-consumer",
  "private": true,
  "type": "module",
  "dependencies": {
    "hacksh-greet": "file:./hacksh-greet.tgz"
  }
}
JSON

cat > "$bin_consumer/pnpm-workspace.yaml" <<'YAML'
overrides:
  hacksh: file:./hacksh.tgz
YAML

cd "$bin_consumer"
pnpm install --no-frozen-lockfile
grep -q 'file:hacksh.tgz' "$bin_consumer/pnpm-lock.yaml"
test -x "$bin_consumer/node_modules/.bin/hacksh-greet"

node --input-type=module -e '
  import assert from "node:assert/strict";
  import { spawnSync } from "node:child_process";

  const bin = process.argv[1];
  const run = (args) => spawnSync(bin, args, { encoding: "utf8" });

  // Help output and exit code 0.
  const help = run(["--help"]);
  assert.equal(help.error, undefined);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /USAGE\s+hacksh-greet/);
  assert.match(help.stdout, /--greeting/);

  // Auto version resolved from the installed package.json.
  const version = run(["--version"]);
  assert.equal(version.status, 0);
  assert.match(version.stdout, /0\.1\.0/);

  // Valid text input: stdout carries greetings, stderr carries structured progress log.
  const textRun = run(["World", "--greeting", "Hi", "--repeat", "2"]);
  assert.equal(textRun.status, 0);
  assert.equal(textRun.stdout, "Hi, World!\nHi, World!\n");
  assert.match(textRun.stderr, /Prepared 2 greeting\(s\) for World/);

  // Valid JSON input.
  const jsonRun = run(["World", "--json"]);
  assert.equal(jsonRun.status, 0);
  assert.deepEqual(JSON.parse(jsonRun.stdout), {
    name: "World",
    greeting: "Hello",
    messages: ["Hello, World!"],
  });

  // Validation error (missing required positional): exit code 2, error on stderr, empty stdout.
  const missing = run([]);
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /NAME/);

  // Validation error (out-of-range option): exit code 2, error on stderr, empty stdout.
  const outOfRange = run(["World", "--repeat", "0"]);
  assert.equal(outOfRange.status, 2);
  assert.equal(outOfRange.stdout, "");
  assert.ok(outOfRange.stderr.trim().length > 0);

  // Domain error (blank name): exit code 1, error on stderr, empty stdout.
  const domainErr = run(["   "]);
  assert.equal(domainErr.status, 1);
  assert.equal(domainErr.stdout, "");
  assert.match(domainErr.stderr, /Recipient name must not be blank/);
' "$bin_consumer/node_modules/.bin/hacksh-greet"

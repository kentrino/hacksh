import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import xterm from "@xterm/headless";

const fixture = fileURLToPath(
  new URL("../packages/hacksh/src/fixtures/prompt-pty-cli.ts", import.meta.url),
);
const driver = fileURLToPath(new URL("prompt-prompts-pty.exp", import.meta.url));

async function runProbe(mode, expectedCode, stdoutFile) {
  const args = [driver, process.execPath, fixture, mode, ...(stdoutFile ? [stdoutFile] : [])];
  const child = spawn("expect", args, {
    env: { ...process.env, NODE_NO_WARNINGS: "1", NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const result = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`PTY probe timed out (${mode})\n${output}`));
    }, 5_000);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  if (result.code !== expectedCode) {
    throw new Error(
      `PTY probe failed (${mode}): ${JSON.stringify({ ...result, expectedCode })}\n${output}`,
    );
  }
  return output;
}

async function effectiveTerminalLines(output, columns = 20) {
  const screen = new xterm.Terminal({
    cols: columns,
    rows: 40,
    convertEol: true,
    allowProposedApi: true,
  });
  try {
    await new Promise((resolve) => screen.write(output, resolve));
    const buffer = screen.buffer.active;
    const lines = Array.from(
      { length: buffer.length },
      (_, row) => buffer.getLine(row)?.translateToString(true) ?? "",
    );
    while (lines.length > 1 && lines.at(-1) === "") lines.pop();
    return lines;
  } finally {
    screen.dispose();
  }
}

const flow = await runProbe("flow", 0);
const longName = "ofabcdefghijklmnopqrstuvwxyz0123456789fF";
if (
  !flow.includes(
    `PROBE_RESULT {"environment":"production","confirmed":true,"name":"${longName}","restored":true}`,
  )
) {
  throw new Error(`PTY flow result was not restored or had wrong values\n${flow}`);
}
const rendered = await effectiveTerminalLines(flow);
for (const expected of ["✔  Environment", "Target: production", "✔  Continue?: Yes"]) {
  if (!rendered.includes(expected)) {
    throw new Error(`PTY prompt output omitted final result line: ${expected}\n${flow}`);
  }
}
if (!rendered.join("").includes(`✔  Name: ${longName}`)) {
  throw new Error(`PTY long input did not render as one wrapped final result\n${flow}`);
}
if (
  rendered.some(
    (line) =>
      line.startsWith("?  ") ||
      line.startsWith("│  ") ||
      line.includes("Too short") ||
      line.includes("at least three"),
  )
) {
  throw new Error(`PTY prompt output retained an erased active block\n${flow}`);
}

// Prompts render on stderr, so a redirected stdout keeps prompts working and receives only data.
const pipedDirectory = await mkdtemp(join(tmpdir(), "hacksh-prompt-probe-"));
try {
  const stdoutFile = join(pipedDirectory, "stdout");
  const piped = await runProbe("flow", 0, stdoutFile);
  const pipedStdout = await readFile(stdoutFile, "utf8");
  if (
    pipedStdout !==
    `PROBE_RESULT {"environment":"production","confirmed":true,"name":"${longName}","restored":true}\n`
  ) {
    throw new Error(`PTY prompts with redirected stdout wrote non-data output\n${pipedStdout}`);
  }
  if (!(await effectiveTerminalLines(piped)).includes("✔  Continue?: Yes")) {
    throw new Error(`PTY prompts with redirected stdout did not render on stderr\n${piped}`);
  }
} finally {
  await rm(pipedDirectory, { recursive: true, force: true });
}

const caught = await runProbe("caught-cancel", 0);
const caughtRendered = await effectiveTerminalLines(caught);
if (!caught.includes('CAUGHT_RESULT {"restored":true}')) {
  throw new Error(`PTY caught cancellation did not restore the terminal\n${caught}`);
}
if (caughtRendered.some((line) => line === "")) {
  throw new Error(`PTY caught cancellation left an internal empty row\n${caught}`);
}
for (const expected of ["first log after cancellation", "second log after cancellation"]) {
  if (caughtRendered.join("").split(expected).length !== 2) {
    throw new Error(`PTY caught cancellation omitted log: ${expected}\n${caught}`);
  }
}
if (caughtRendered.some((line) => line.includes("Caught cancellation"))) {
  throw new Error(`PTY caught cancellation redrew a dead prompt\n${caught}`);
}

const cancellation = await runProbe("cancel", 130);
if (!cancellation.includes("Prompt cancelled") || !cancellation.includes("cancelled")) {
  throw new Error(`PTY cancellation was not identified\n${cancellation}`);
}
if ((await effectiveTerminalLines(cancellation)).some((line) => line === "?  Cancel me")) {
  throw new Error(`PTY cancellation left the active prompt on screen\n${cancellation}`);
}

process.stdout.write(
  "PTY prompt probe passed: close, narrow redraw, multiline, long input, redirected stdout, cancellation, restoration\n",
);

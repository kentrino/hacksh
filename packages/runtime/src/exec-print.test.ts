import { getEventListeners } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import type { ExecOutputPrintEvent, PrintEvent } from "@hacksh/printer";
import { createExec, TerminalLock, type ExecContext, type ExecFailure } from "./index.ts";

class TestExecError extends Error {
  readonly result: ExecFailure;
  constructor(message: string, options: { result: ExecFailure; cause?: unknown }) {
    super(message, options);
    this.result = options.result;
  }
}

const node = process.execPath;

function harness(print?: ExecContext["print"]) {
  const events: PrintEvent[] = [];
  const terminal = new TerminalLock();
  const exec = createExec({
    env: undefined,
    mode: { interactive: false },
    print: print ?? ((event) => void events.push(event)),
    terminal,
    signal: new AbortController().signal,
    createError: (message, options) => new TestExecError(message, options),
  });
  const lines = () =>
    events
      .filter((event): event is ExecOutputPrintEvent => event.type === "exec-output")
      .map((event) => `${event.stream}:${event.text}`);
  return { exec, events, lines, terminal };
}

const run = (code: string) => ["-e", code];

describe("exec stream mode print", () => {
  it("splits lines across chunk boundaries, including a split multi-byte character", async () => {
    const { exec, lines } = harness();
    const code = `
      const out = Buffer.from("ab\\u3042c\\r\\nsecond\\nthird", "utf8");
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      (async () => {
        for (const part of [out.subarray(0, 3), out.subarray(3, 4), out.subarray(4, 9), out.subarray(9)]) {
          process.stdout.write(part); await wait(20);
        }
      })();`;
    const result = await exec(node, run(code), { stdout: "print", display: false });
    expect(lines()).toEqual(["stdout:abあc", "stdout:second", "stdout:third"]);
    expect(result.stdout).toBe("abあc\r\nsecond\nthird");
  });

  it("flushes the partial tail and keeps empty lines", async () => {
    const { exec, lines } = harness();
    await exec(node, run(`process.stdout.write("a\\n\\nlast")`), { stdout: "print" });
    expect(lines()).toEqual(["stdout:a", "stdout:", "stdout:last"]);
  });

  it("strips control sequences from the display but not from the result", async () => {
    const { exec, lines } = harness();
    const raw = "\u001b[31mred\u001b[0m\u001b]0;title\u0007 x\u0007\ty\u001b[2K\n";
    const result = await exec(node, run(`process.stdout.write(${JSON.stringify(raw)})`), {
      stdout: "print",
    });
    expect(lines()).toEqual(["stdout:red x    y"]);
    expect(result.stdout).toBe(raw.slice(0, -1));
  });

  it("shows only the last carriage-return segment of a line", async () => {
    const { exec, lines } = harness();
    await exec(node, run(`process.stdout.write("10%\\r50%\\r100%\\ndone\\n")`), {
      stdout: "print",
    });
    expect(lines()).toEqual(["stdout:100%", "stdout:done"]);
  });

  it("redacts whole lines, including a secret split across chunks", async () => {
    const { exec, lines } = harness();
    const code = `process.stdout.write("token=sec"); setTimeout(() => process.stdout.write("ret end\\n"), 30)`;
    const result = await exec(node, run(code), { stdout: "print", redact: ["secret"] });
    expect(lines()).toEqual(["stdout:token=*** end"]);
    expect(result.stdout).toBe("token=secret end");
  });

  it("redacts a secret that escape stripping joins together", async () => {
    const { exec, lines } = harness();
    const raw = "sec\u001b[0mret and sec\u0001ret\n";
    const result = await exec(node, run(`process.stdout.write(${JSON.stringify(raw)})`), {
      stdout: "print",
      redact: ["secret"],
    });
    expect(lines()).toEqual(["stdout:*** and ***"]);
    expect(result.stdout).toBe(raw.slice(0, -1));
  });

  it("prints stdout and stderr, each only when set to print", async () => {
    const both = harness();
    const code = `console.log("out"); console.error("err")`;
    const result = await both.exec(node, run(code), { stdout: "print", stderr: "print" });
    expect([...both.lines()].sort()).toEqual(["stderr:err", "stdout:out"]);
    expect(result).toMatchObject({ stdout: "out", stderr: "err" });

    const onlyErr = harness();
    await onlyErr.exec(node, run(code), { stderr: "print" });
    expect(onlyErr.lines()).toEqual(["stderr:err"]);
  });

  it("emits no output events for pipe and reports print in the exec event", async () => {
    const piped = harness();
    await piped.exec(node, run(`console.log("quiet")`));
    expect(piped.lines()).toEqual([]);
    expect(piped.events[0]).toMatchObject({ stdio: { stdout: "pipe", stderr: "pipe" } });
    const printed = harness();
    await printed.exec(node, run(`console.log("loud")`), { stdout: "print" });
    expect(printed.events[0]).toMatchObject({ stdio: { stdout: "print", stderr: "pipe" } });
  });

  it("does not take the terminal lock", async () => {
    const { exec, terminal } = harness();
    const pending = exec(node, run(`setTimeout(() => console.log("x"), 50)`), { stdout: "print" });
    expect(terminal.owner).toBeUndefined();
    await pending;
  });

  it("shows output of a failing command before rejecting", async () => {
    const { exec, lines } = harness();
    const error = await exec(node, run(`console.log("before"); process.exit(3)`), {
      stdout: "print",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TestExecError);
    expect(lines()).toEqual(["stdout:before"]);
  });

  it("shows the received lines and the tail when the output limit is hit", async () => {
    const { exec, lines } = harness();
    const result = await exec(node, run(`process.stdout.write("one\\ntwo-and-more\\n")`), {
      stdout: "print",
      maxBuffer: 8,
      reject: false,
    });
    expect(result).toMatchObject({ status: "failed", reason: "output-limit" });
    expect(lines()).toEqual(["stdout:one", "stdout:two-"]);
  });

  it("flushes the tail on timeout and prints nothing after settling", async () => {
    const { exec, lines } = harness();
    const result = await exec(
      node,
      run(`process.stdout.write("partial"); setInterval(() => {}, 1000)`),
      { stdout: "print", timeout: 300, reject: false, forceKillAfterDelay: 100 },
    );
    expect(result).toMatchObject({ reason: "timeout" });
    const seen = lines();
    expect(seen).toEqual(["stdout:partial"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(lines()).toEqual(seen);
  });

  it("delivers lines in order and finishes them all before resolving, even with a slow printer", async () => {
    const delivered: string[] = [];
    const { exec } = harness(async (event) => {
      if (event.type !== "exec-output") return;
      await new Promise((resolve) => setTimeout(resolve, 30));
      delivered.push(event.text);
    });
    await exec(node, run(`console.log("1"); console.log("2"); console.log("3")`), {
      stdout: "print",
      display: false,
    });
    expect(delivered).toEqual(["1", "2", "3"]);
  });

  it("rejects with the printer's error only after the child finished, and stops printing", async () => {
    const seen: string[] = [];
    const failure = new Error("printer broke");
    const { exec, terminal } = harness((event) => {
      if (event.type !== "exec-output") return;
      seen.push(event.text);
      if (seen.length === 1) throw failure;
    });
    const signal = new AbortController().signal;
    const code = `
      console.log("first");
      setTimeout(() => console.log("second"), 50);
      setTimeout(() => { require("node:fs").writeFileSync(process.argv[1], "finished"); }, 250);`;
    const marker = join(tmpdir(), `hacksh-print-${process.pid}-${Date.now()}`);
    const rejection = await exec(node, [...run(code), marker], {
      stdout: "print",
      display: false,
      signal,
    }).catch((caught: unknown) => caught);
    expect(rejection).toBe(failure);
    // The child had already run to completion when exec rejected.
    expect(readFileSync(marker, "utf8")).toBe("finished");
    rmSync(marker);
    expect(seen).toEqual(["first"]);
    expect(terminal.owner).toBeUndefined();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  });

  it("still shows output lines with display false, but not the command line", async () => {
    const { exec, events } = harness();
    await exec(node, run(`console.log("hi")`), { stdout: "print", display: false });
    expect(events.map((event) => event.type)).toEqual(["exec-output"]);
  });

  it("rejects an invalid stream mode", async () => {
    const { exec } = harness();
    await expect(exec(node, [], { stdout: "tty" as never })).rejects.toThrow(
      '"pipe" or "inherit" or "print"',
    );
  });
});

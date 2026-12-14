import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import { expect, it } from "vite-plus/test";

const enter = "\x1b[?1049h";
const leave = "\x1b[?1049l";
const result = 'first result\n{\n  "value": 42\n}\n';

async function run(options: Record<string, string> = {}) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./fixtures/dashboard-cli.ts", import.meta.url))],
    {
      env: { PATH: process.env.PATH, NO_COLOR: "1", ...options },
    },
  );
  let output = "";
  let sent = false;
  const data = child.onData((chunk) => {
    output += chunk;
    if (options.INTERRUPT && !sent && output.includes("ready log")) {
      sent = true;
      child.write("\x03");
    }
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
  try {
    const code = await new Promise<number>((resolve) =>
      child.onExit((event) => resolve(event.exitCode)),
    );
    const [screen, final] = output.replaceAll("\r", "").split(leave);
    return { code, screen, final };
  } finally {
    clearTimeout(timer);
    data.dispose();
  }
}

it("restores the screen and writes only the captured output on success", async () => {
  const { code, screen, final } = await run();
  expect(code).toBe(0);
  expect(screen).toContain(enter);
  expect(screen).toContain("ready log");
  expect(screen).not.toContain("debug log");
  // The PTY multiplexes Ink’s cursor restoration on stderr with stdout.
  expect(final?.replaceAll("\x1b[?25h", "")).toBe(result);
});

it("keeps diagnostics and logs at the explicit threshold after a failure", async () => {
  const { code, final } = await run({ FAIL_COMMAND: "1", DASHBOARD_LOG_LEVEL: "debug" });
  expect(code).toBe(1);
  expect(final).toContain("debug log");
  expect(final).not.toContain("trace log");
  expect(final).toContain("ready log");
  expect(final).toContain("command failed");
  expect(final).toContain(result);
});

it("restores the screen on Ctrl+C", async () => {
  const { code, final } = await run({ INTERRUPT: "1" });
  expect(code).toBe(130);
  expect(final).toContain("ready log");
});

it("retains the ordinary printer on CI even with all streams on a TTY", async () => {
  const { code, screen } = await run({ CI: "1" });
  expect(code).toBe(0);
  expect(screen).not.toContain(enter);
  expect(screen).toContain("ready log");
  expect(screen).toContain(result);
});

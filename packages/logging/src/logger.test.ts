import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vite-plus/test";
import type { PrintEvent } from "@hacksh/printer";
import { createLogger, filterLogPrinter, createFileLogPrinter } from "./index.ts";

it("preserves child properties and filters each destination independently", async () => {
  const dir = await mkdtemp(join(tmpdir(), "logging-"));
  const file = join(dir, "nested", "events.jsonl");
  const events: PrintEvent[] = [];
  const logger = createLogger(
    filterLogPrinter(
      {
        print(event) {
          events.push(event);
        },
      },
      "debug",
    ),
    ["app"],
  );
  const child = logger.with({ name: "test" }).getChild("child");
  child.trace("ignored");
  child.debug("debug");
  child.warn("Hello {name}");
  expect(events).toHaveLength(2);
  const output = createFileLogPrinter({ file, level: "warning" });
  try {
    try {
      for (const event of events) await output.print(event);
    } finally {
      await output.close();
    }
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      category: ["app", "child"],
      message: "Hello test",
      properties: { name: "test" },
      level: "warning",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

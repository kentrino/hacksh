import { z } from "zod";
import { definePipeCommand, defineCommand, HackshError, pipe, runMain } from "../index.ts";

const Item = z.object({ index: z.number() });

const lines = definePipeCommand({
  name: "lines",
  args: z.object({
    count: z.coerce.number().int(),
    exitCode: z.coerce.number().optional(),
    fail: z.boolean().default(false),
  }),
  output: pipe.jsonLines(Item),
  async run({ args, emit }) {
    try {
      for (let index = 0; index < args.count; index += 1) await emit({ index });
    } catch (error) {
      if (args.fail) throw new HackshError("fixture failed after the disconnection");
      if (args.exitCode === undefined) throw error;
    }
    return args.exitCode;
  },
});

const one = definePipeCommand({
  name: "one",
  args: z.object({ catch: z.boolean().default(false) }),
  input: pipe.json(z.object({})),
  output: pipe.json(z.object({ ok: z.boolean() })),
  async run({ args, emit }) {
    try {
      await emit({ ok: true });
    } catch (error) {
      if (!args.catch) throw error;
    }
    return 0;
  },
});

const command = defineCommand({ name: "pipe-fixture", subCommands: { lines, one } });

const pipeExitCode = process.env.PIPE_FIXTURE_PIPE_EXIT_CODE;
await runMain(
  command,
  pipeExitCode === undefined ? {} : { exitCodes: { pipe: Number(pipeExitCode) } },
);

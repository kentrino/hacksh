import { defineFeature } from "../feature-command.ts";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { frameworks, environments } from "../choices.ts";
export const prompts = {
  autocomplete: defineFeature({
    description: "Demonstrate prompt.autocomplete with placeholder and sortBy",
    async run({ prompt, output }) {
      const framework = await prompt.autocomplete({
        message: "Choose a runtime",
        placeholder: "Type to filter...",
        options: frameworks,
        sortBy: (item) => item.priority,
      });
      output.json({ framework });
    },
  }),
  select: defineFeature({
    description: "Demonstrate prompt.select with initialValue and sortBy",
    async run({ prompt, output }) {
      const environment = await prompt.select({
        message: "Select environment",
        options: environments,
        initialValue: "staging",
        sortBy: (item) => item.priority,
      });
      output.json({ environment });
    },
  }),
  text: defineFeature({
    description: "Demonstrate prompt.text with placeholder and validate",
    async run({ prompt, output }) {
      const release = await prompt.text({
        message: "Release tag",
        placeholder: "v1.0.0",
        validate: (value) =>
          /^v\d+\.\d+\.\d+$/.test(value) ? undefined : "Use semantic version format (e.g. v1.0.0)",
      });
      output.json({ release });
    },
  }),
  confirm: defineFeature({
    description: "Demonstrate prompt.confirm with initialValue",
    async run({ prompt, output }) {
      const confirmed = await prompt.confirm({
        message: "Proceed with the operation?",
        initialValue: false,
      });
      output.json({ confirmed });
    },
  }),
  wait: defineFeature({
    description: "Demonstrate ctx.wait with persistent result and end: 'vanish'",
    args: z.object({
      durationMs: z.coerce
        .number()
        .int()
        .min(0)
        .default(250)
        .meta({ valueName: "MS", description: "Simulated wait duration in milliseconds" }),
    }),
    async run({ args, wait, signal, output }) {
      const prepared = await wait(
        async () => {
          await delay(args.durationMs, undefined, { signal });
          return { ready: true };
        },
        { message: "Preparing step (vanishes on completion)", end: "vanish" },
      );

      const finished = await wait(
        async () => {
          await delay(args.durationMs, undefined, { signal });
          return { completed: true };
        },
        { message: "Running final step" },
      );

      output.json({ prepared, finished });
    },
  }),
};

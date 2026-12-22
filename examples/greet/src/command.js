import { z } from "zod";
import { defineCommand, HackshError } from "hacksh";

export const greetCommand = defineCommand({
  name: "hacksh-greet",
  version: "auto",
  description: "Greet a recipient from a packable hacksh CLI",
  args: z.object({
    positionals: z.tuple([
      z.string().min(1).meta({ title: "NAME", description: "Recipient name" }),
    ]),
    greeting: z
      .string()
      .min(1)
      .default("Hello")
      .meta({ alias: "g", description: "Greeting phrase" }),
    repeat: z.coerce
      .number()
      .int()
      .min(1)
      .max(5)
      .default(1)
      .meta({ alias: "r", description: "Number of lines to print (1-5)" }),
    json: z.boolean().default(false).meta({ description: "Print structured JSON output" }),
  }),
  run({ args, logger, output }) {
    const [name] = args.positionals;
    if (name.trim().length === 0) {
      throw new HackshError("Recipient name must not be blank");
    }

    const messages = Array.from({ length: args.repeat }, () => `${args.greeting}, ${name}!`);
    logger.info("Prepared {count} greeting(s) for {name}", {
      count: messages.length,
      name,
    });

    if (args.json) {
      output.json({ name, greeting: args.greeting, messages });
      return;
    }

    for (const line of messages) {
      output.println(line);
    }
  },
});

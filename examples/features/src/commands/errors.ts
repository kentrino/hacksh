import { defineFeature } from "../feature-command.ts";
import { z } from "zod";
import { HackshError } from "hacksh";
class ExampleAppError extends HackshError {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const errorsCommand = defineFeature({
  description: "Demonstrate HackshError subclasses, detail kinds (usage/exit), and exit codes",
  args: z.object({
    kind: z
      .enum(["app", "usage", "exit", "return-code"])
      .default("app")
      .meta({ alias: "k", valueName: "KIND", description: "Failure mode to trigger" }),
    exitCode: z.coerce
      .number()
      .int()
      .min(0)
      .max(255)
      .default(2)
      .meta({ valueName: "CODE", description: "Exit status for exit or return-code" }),
  }),
  run({ args }) {
    switch (args.kind) {
      case "app":
        throw new ExampleAppError("E_DEMO", "Expected application failure via HackshError");
      case "usage":
        throw new HackshError("Invalid option combination reported with usage", { kind: "usage" });
      case "exit":
        throw new HackshError(`Exited with status ${args.exitCode}`, {
          kind: "exit",
          exitCode: args.exitCode,
        });
      case "return-code":
        return args.exitCode;
    }
  },
});

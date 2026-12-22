import { defineFeature } from "../feature-command.ts";

export const hiddenCommand = defineFeature({
  hidden: true,
  description: "Hidden subcommand omitted from parent help but still callable by name",
  run({ output }) {
    output.println("hidden subcommand executed");
  },
});

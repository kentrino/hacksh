import { defineFeature } from "../feature-command.ts";

export const pathsCommand = defineFeature({
  description: "Inspect resolved application paths",
  run({ paths, output }) {
    output.json(paths);
  },
});

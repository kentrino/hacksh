import { defineFeature } from "../feature-command.ts";

export const dataCommand = defineFeature({
  description: "Read typed invocation data",
  run({ data, output }) {
    output.json(data);
  },
});

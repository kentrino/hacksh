import { defineFeature } from "../feature-command.ts";
import { describeCommandTree } from "hacksh";

export function treeCommand(getRoot: () => Parameters<typeof describeCommandTree>[0]) {
  return defineFeature({
    description: "Inspect the command tree",
    run({ output }) {
      output.json(describeCommandTree(getRoot()));
    },
  });
}

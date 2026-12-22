import { defineFeature } from "../feature-command.ts";
import { explainCommand as explain, renderExplanation } from "hacksh";

export function explainCommand(getRoot: () => Parameters<typeof explain>[0], exampleDir: string) {
  return defineFeature({
    description: "Explain argument sources for the command after --",
    async run({ rawArgs, output }) {
      const targetArgv = rawArgs.passthrough.length > 0 ? rawArgs.passthrough : ["meta"];
      const explanation = await explain(getRoot(), targetArgv, {
        config: { cwd: exampleDir },
      });
      output.println(renderExplanation(explanation));
    },
  });
}

import { defineCommand } from "hacksh";
import { environments, frameworks } from "../choices.ts";
import { setTimeout as delay } from "node:timers/promises";

export const configure = defineCommand({
  description: "Configure the runtime and deployment environment for a preview",
  async run({ prompt, wait, signal, logger, output }) {
    const framework = await prompt.autocomplete({
      message: "Choose a runtime",
      placeholder: "Type to filter...",
      options: frameworks,
      sortBy: (item) => item.priority,
    });
    const environment = await prompt.select({
      message: "Select environment",
      options: environments,
      initialValue: "staging",
      sortBy: (item) => item.priority,
    });
    const release = await prompt.text({
      message: "Release tag",
      placeholder: "v1.0.0",
      validate: (value) => (value.length === 0 ? "A release tag is required" : undefined),
    });
    const confirmed = await prompt.confirm({
      message: `Continue with ${framework} (${environment}) ${release}?`,
      initialValue: true,
    });
    if (!confirmed) {
      logger.warn("Cancelled by user confirmation");
      return 1;
    }
    await wait(() => delay(200, undefined, { signal }), {
      message: "Applying configuration",
    });
    output.json({ framework, environment, release, confirmed });
  },
});

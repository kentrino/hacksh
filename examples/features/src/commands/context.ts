import { getContext, withContext } from "hacksh";
import { defineFeature } from "../feature-command.ts";

async function nodeVersion() {
  const { exec, logger } = getContext();
  logger.info("Checking Node.js version");
  const { stdout } = await exec(process.execPath, ["--version"]);
  return stdout;
}

export const contextCommand = defineFeature({
  description: "Share the command's exec and a scoped logger with a helper",
  async run({ logger, output }) {
    const version = await withContext({ logger: logger.getChild("runtime") }, nodeVersion);
    output.println(version);
  },
});

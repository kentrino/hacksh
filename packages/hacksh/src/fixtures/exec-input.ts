import { defineCommand, runMain } from "../index.ts";

await runMain(
  defineCommand({
    name: "demo",
    async run({ exec }) {
      await exec(
        "sh",
        [
          "-c",
          'stty -opost; echo first; echo ENTER_PASSWORD >&2; read -r answer; stty opost; test "$answer" = ok',
        ],
        {
          stdin: "inherit",
          stdout: "print",
          stderr: "print",
          display: process.env.DISPLAY_COMMAND === "yes",
        },
      );
    },
  }),
);

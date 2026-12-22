import { defineCommand } from "hacksh";
import { locations } from "../scene.ts";
export const list = defineCommand({
  description: "List available viewing locations",
  run({ output }) {
    output.println(locations.join("\n"));
  },
});

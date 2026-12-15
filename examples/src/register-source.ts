// PTY children run in Node outside Vitest. Mirror the example aliases without requiring dist.
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "hacksh" || specifier === "hacksh/printer") {
      const entry = specifier === "hacksh" ? "index" : "printer-api";
      return {
        shortCircuit: true,
        url: new URL(`../../packages/hacksh/src/${entry}.ts`, import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

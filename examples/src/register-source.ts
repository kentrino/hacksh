// PTY children run in Node outside Vitest. Mirror the example aliases without requiring dist.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
// Packed tests must use the installed public exports.
if (existsSync(new URL("../../packages/hacksh/src/index.ts", import.meta.url)))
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

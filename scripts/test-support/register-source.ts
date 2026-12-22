// PTY children run in Node outside Vitest. Mirror the example aliases without requiring dist.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
// Packed tests must use the installed public exports.
if (existsSync(new URL("../../packages/hacksh/src/index.ts", import.meta.url)))
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const entries: Record<string, string> = {
        hacksh: "index",
        "hacksh/ui": "ui",
        "hacksh/context": "context",
        "hacksh/logging": "logging",
        "hacksh/printer": "printer-api",
        "hacksh/testing": "testing",
      };
      const entry = entries[specifier];
      if (entry) {
        return {
          shortCircuit: true,
          url: new URL(`../../packages/hacksh/src/${entry}.ts`, import.meta.url).href,
        };
      }
      return nextResolve(specifier, context);
    },
  });

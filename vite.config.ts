import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      "**/dist/**",
      "coverage/**",
      "pnpm-lock.yaml",
      "CHANGELOG.md",
      ".cursor/skills/**",
    ],
  },
  lint: {
    ignorePatterns: [
      "**/dist/**",
      "coverage/**",
      ".cursor/skills/**",
      ".agents/skills/verify-hacksh/templates/**",
    ],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
  },
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "examples/*/src/**/*.test.ts", "scripts/**/*.test.ts"],
    alias: [
      {
        find: /^hacksh$/,
        replacement: fileURLToPath(new URL("./packages/hacksh/src/index.ts", import.meta.url)),
      },
      {
        find: /^hacksh\/ui$/,
        replacement: fileURLToPath(new URL("./packages/hacksh/src/ui.ts", import.meta.url)),
      },
      {
        find: /^hacksh\/context$/,
        replacement: fileURLToPath(new URL("./packages/hacksh/src/context.ts", import.meta.url)),
      },
      {
        find: /^hacksh\/logging$/,
        replacement: fileURLToPath(new URL("./packages/hacksh/src/logging.ts", import.meta.url)),
      },
      {
        find: /^hacksh\/printer$/,
        replacement: fileURLToPath(
          new URL("./packages/hacksh/src/printer-api.ts", import.meta.url),
        ),
      },
      {
        find: /^hacksh\/testing$/,
        replacement: fileURLToPath(new URL("./packages/hacksh/src/testing.ts", import.meta.url)),
      },
    ],
  },
});

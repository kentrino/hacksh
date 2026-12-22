import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: [
      "src/index.ts",
      "src/context.ts",
      "src/printer-api.ts",
      "src/logging.ts",
      "src/ui.ts",
      "src/testing.ts",
    ],
    format: ["esm"],
    platform: "node",
    dts: true,
    sourcemap: true,
    fixedExtension: false,
    deps: {
      alwaysBundle: [/^@hacksh\//, /^culori(\/|$)/],
    },
  },
});

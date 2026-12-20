import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { checkWorkspaceBoundaries, formatViolations } from "./check-boundaries.ts";

const tempRoots: string[] = [];

function createFixtureWorkspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "hacksh-boundaries-"));
  tempRoots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relativePath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("checkWorkspaceBoundaries", () => {
  it("allows the shared terminal driver only from tests", () => {
    const driver = 'import "../../../scripts/test-support/terminal.ts";';
    const root = createFixtureWorkspace({
      "packages/ui/package.json": JSON.stringify({
        name: "@hacksh/ui",
        private: true,
        exports: { ".": "./src/view.ts" },
      }),
      "packages/ui/src/view.test.ts": driver,
      "packages/ui/src/view.ts": driver,
    });
    expect(checkWorkspaceBoundaries(root).map((v) => path.basename(v.file))).toEqual(["view.ts"]);
  });

  it("passes on the real workspace", () => {
    const workspaceRoot = path.resolve(import.meta.dirname, "..");
    const violations = checkWorkspaceBoundaries(workspaceRoot);
    expect(violations, formatViolations(violations, workspaceRoot)).toEqual([]);
  });

  it("rejects printer -> runtime type-only imports and TS import() types", () => {
    const root = createFixtureWorkspace({
      "packages/plain-printer/package.json": JSON.stringify({
        name: "@hacksh/plain-printer",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/plain-printer/src/index.ts": [
        'import type { Lock } from "@hacksh/runtime";',
        'export type Guard = import("@hacksh/runtime").Guard;',
        "export type Combined = Lock & Guard;",
      ].join("\n"),
      "packages/runtime/package.json": JSON.stringify({
        name: "@hacksh/runtime",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
        dependencies: { "@hacksh/plain-printer": "workspace:*" },
      }),
      "packages/runtime/src/index.ts": "export interface Lock {}\nexport interface Guard {}\n",
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(2);
    expect(violations[0]?.message).toContain('not allowed to import "@hacksh/runtime"');
    expect(violations[0]?.line).toBe(1);
    expect(violations[1]?.message).toContain('not allowed to import "@hacksh/runtime"');
    expect(violations[1]?.line).toBe(2);
  });

  it("rejects parser -> hacksh relative-path escapes", () => {
    const root = createFixtureWorkspace({
      "packages/parser/package.json": JSON.stringify({
        name: "@hacksh/parser",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/parser/src/index.ts":
        'import { runCommand } from "../../hacksh/src/run.ts";\nexport { runCommand };\n',
      "packages/hacksh/package.json": JSON.stringify({
        name: "hacksh",
        type: "module",
        exports: { ".": "./dist/index.js" },
      }),
      "packages/hacksh/src/run.ts": "export function runCommand() {}\n",
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('escapes package "@hacksh/parser"');
    expect(violations[0]?.line).toBe(1);
  });

  it("rejects non-exported internal subpaths and hacksh runtime dependencies on @hacksh/*", () => {
    const root = createFixtureWorkspace({
      "packages/schema/package.json": JSON.stringify({
        name: "@hacksh/schema",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/schema/src/index.ts": 'export * from "./schema.ts";\n',
      "packages/schema/src/schema.ts": "export const x = 1;\n",
      "packages/hacksh/package.json": JSON.stringify({
        name: "hacksh",
        type: "module",
        exports: { ".": "./dist/index.js" },
        dependencies: {
          "@hacksh/schema": "workspace:*",
        },
      }),
      "packages/hacksh/src/index.ts":
        'import { x } from "@hacksh/schema/src/schema.ts";\nexport { x };\n',
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(violations).toHaveLength(2);
    expect(
      violations.some((v) => v.message.includes('in "devDependencies", not "dependencies"')),
    ).toBe(true);
    expect(
      violations.some((v) => v.message.includes('non-exported subpath "./src/schema.ts"')),
    ).toBe(true);
  });

  it("allows hacksh dynamic import of an exported internal subpath when declared", () => {
    const root = createFixtureWorkspace({
      "packages/plain-printer/package.json": JSON.stringify({
        name: "@hacksh/plain-printer",
        private: true,
        type: "module",
        exports: {
          ".": "./src/index.ts",
          "./interactive": "./src/interactive.ts",
        },
      }),
      "packages/plain-printer/src/index.ts": "export const name = 'printer';\n",
      "packages/plain-printer/src/interactive.ts":
        "export function createInteractivePrinter() {}\n",
      "packages/hacksh/package.json": JSON.stringify({
        name: "hacksh",
        type: "module",
        exports: {
          ".": "./dist/index.js",
          "./testing": "./dist/testing.js",
        },
        devDependencies: {
          "@hacksh/plain-printer": "workspace:*",
        },
      }),
      "packages/hacksh/src/run.ts": [
        "export async function loadInteractivePrinter() {",
        '  return await import("@hacksh/plain-printer/interactive");',
        "}",
      ].join("\n"),
      "packages/hacksh/src/run.test.ts": 'import type {} from "hacksh/testing";\n',
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(violations, formatViolations(violations, root)).toEqual([]);
  });

  it("rejects unknown packages, missing internal package metadata, reverse deps, and undeclared imports", () => {
    const root = createFixtureWorkspace({
      "packages/extra/package.json": JSON.stringify({
        name: "@hacksh/extra",
        private: true,
        exports: { ".": "./src/index.ts" },
      }),
      "packages/schema/package.json": JSON.stringify({
        name: "@hacksh/schema",
        dependencies: {
          hacksh: "workspace:*",
        },
      }),
      "packages/parser/package.json": JSON.stringify({
        name: "@hacksh/parser",
        private: true,
        exports: { ".": "./src/index.ts" },
      }),
      "packages/parser/src/index.ts": 'import { x } from "@hacksh/schema";\nexport { x };\n',
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(violations.some((v) => v.message.includes('Unknown package "@hacksh/extra"'))).toBe(
      true,
    );
    expect(violations.some((v) => v.message.includes('must set "private": true'))).toBe(true);
    expect(violations.some((v) => v.message.includes('must declare an "exports" map'))).toBe(true);
    expect(
      violations.some((v) => v.message.includes('must not depend on public package "hacksh"')),
    ).toBe(true);
    expect(
      violations.some((v) =>
        v.message.includes('without declaring "@hacksh/schema" in package.json'),
      ),
    ).toBe(true);
  });

  it("allows parser, runtime, printer, and hacksh to depend on @hacksh/errors", () => {
    const root = createFixtureWorkspace({
      "packages/errors/package.json": JSON.stringify({
        name: "@hacksh/errors",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/errors/src/index.ts": "export class HackshError extends Error {}\n",
      "packages/parser/package.json": JSON.stringify({
        name: "@hacksh/parser",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
        dependencies: { "@hacksh/errors": "workspace:*" },
      }),
      "packages/parser/src/index.ts": 'export { HackshError } from "@hacksh/errors";\n',
      "packages/plain-printer/package.json": JSON.stringify({
        name: "@hacksh/plain-printer",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
        dependencies: { "@hacksh/errors": "workspace:*" },
      }),
      "packages/plain-printer/src/index.ts": 'export { HackshError } from "@hacksh/errors";\n',
      "packages/runtime/package.json": JSON.stringify({
        name: "@hacksh/runtime",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
        dependencies: { "@hacksh/errors": "workspace:*" },
      }),
      "packages/runtime/src/index.ts": 'export { HackshError } from "@hacksh/errors";\n',
      "packages/hacksh/package.json": JSON.stringify({
        name: "hacksh",
        type: "module",
        exports: { ".": "./dist/index.js" },
        devDependencies: { "@hacksh/errors": "workspace:*" },
      }),
      "packages/hacksh/src/index.ts": 'export { HackshError } from "@hacksh/errors";\n',
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(violations, formatViolations(violations, root)).toEqual([]);
  });

  it("rejects @hacksh/errors reverse dependencies on @hacksh/plain-printer or hacksh", () => {
    const root = createFixtureWorkspace({
      "packages/errors/package.json": JSON.stringify({
        name: "@hacksh/errors",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
        dependencies: {
          "@hacksh/plain-printer": "workspace:*",
          hacksh: "workspace:*",
        },
      }),
      "packages/errors/src/index.ts": [
        'import type { Printer } from "@hacksh/plain-printer";',
        'import { runCommand } from "hacksh";',
        "export type P = Printer;",
        "export { runCommand };",
      ].join("\n"),
      "packages/plain-printer/package.json": JSON.stringify({
        name: "@hacksh/plain-printer",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/plain-printer/src/index.ts": "export interface Printer {}\n",
      "packages/hacksh/package.json": JSON.stringify({
        name: "hacksh",
        type: "module",
        exports: { ".": "./dist/index.js" },
      }),
      "packages/hacksh/src/index.ts": "export function runCommand() {}\n",
    });

    const violations = checkWorkspaceBoundaries(root);
    expect(
      violations.some((v) =>
        v.message.includes(
          'Package "@hacksh/errors" is not allowed to depend on "@hacksh/plain-printer"',
        ),
      ),
    ).toBe(true);
    expect(
      violations.some((v) =>
        v.message.includes(
          'Internal package "@hacksh/errors" must not depend on public package "hacksh"',
        ),
      ),
    ).toBe(true);
    expect(
      violations.some((v) =>
        v.message.includes(
          'Package "@hacksh/errors" is not allowed to import "@hacksh/plain-printer"',
        ),
      ),
    ).toBe(true);
    expect(
      violations.some((v) =>
        v.message.includes('Package "@hacksh/errors" is not allowed to import "hacksh"'),
      ),
    ).toBe(true);
  });
});

it.each([
  ["help", "hacksh"],
  ["parser", "@hacksh/help"],
  ["plain-printer", "@hacksh/help"],
  ["plain-printer", "@hacksh/ui"],
  ["plain-printer", "@hacksh/pretty-printer"],
  ["logger-contract", "@hacksh/shared"],
  ["logging", "@hacksh/parser"],
  ["logging", "@hacksh/plain-printer"],
  ["context", "hacksh"],
  ["testing", "hacksh"],
  ["config", "hacksh"],
  ["pipe", "hacksh"],
  ["plain-printer", "@hacksh/logging"],
])("rejects type imports from %s to %s", (source, target) => {
  const root = createFixtureWorkspace({
    [`packages/${source}/package.json`]: JSON.stringify({
      name: `@hacksh/${source}`,
      private: true,
      exports: { ".": "./src/index.ts" },
    }),
    [`packages/${source}/src/index.ts`]: `export type { Forbidden } from "${target}";`,
    [`packages/${target.split("/").at(-1)}/package.json`]: JSON.stringify({
      name: target,
      private: target !== "hacksh",
      exports: { ".": "./src/index.ts" },
    }),
  });
  expect(checkWorkspaceBoundaries(root)).toContainEqual(
    expect.objectContaining({
      message: expect.stringContaining(`not allowed to import "${target}"`),
      line: 1,
    }),
  );
});

it("keeps printer implementations out of help", () => {
  const root = createFixtureWorkspace({
    "packages/help/package.json": JSON.stringify({
      name: "@hacksh/help",
      private: true,
      exports: { ".": "./src/index.ts" },
      devDependencies: { "@hacksh/plain-printer": "workspace:*" },
    }),
    "packages/plain-printer/package.json": JSON.stringify({
      name: "@hacksh/plain-printer",
      private: true,
      exports: { ".": "./src/index.ts" },
    }),
    "packages/help/src/index.ts": [
      'import type { UsageSummary } from "@hacksh/plain-printer";',
      'export type { UsageOptionSummary } from "@hacksh/plain-printer";',
      'import { createPlainPrinter } from "@hacksh/plain-printer";',
      'void import("@hacksh/plain-printer");',
    ].join("\n"),
  });
  expect(checkWorkspaceBoundaries(root).map((v) => v.line)).toEqual([3, 4]);
});

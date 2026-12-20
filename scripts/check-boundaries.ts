import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "vite-plus";

export const ALLOWED_INTERNAL_DEPS: Readonly<Record<string, readonly string[]>> = {
  "@hacksh/errors": [],
  "@hacksh/schema": [],
  "@hacksh/parser": ["@hacksh/errors", "@hacksh/schema"],
  "@hacksh/theme": [],
  "@hacksh/ui": ["@hacksh/theme"],
  "@hacksh/logger-contract": [],
  "@hacksh/shared": ["@hacksh/errors"],
  "@hacksh/pretty-printer": ["@hacksh/plain-printer", "@hacksh/theme", "@hacksh/ui"],
  "@hacksh/plain-printer": ["@hacksh/errors", "@hacksh/logger-contract", "@hacksh/shared"],
  "@hacksh/runtime": ["@hacksh/errors", "@hacksh/plain-printer"],
  "@hacksh/logging": ["@hacksh/errors", "@hacksh/logger-contract", "@hacksh/shared"],
  "@hacksh/pipe": ["@hacksh/errors", "@hacksh/plain-printer", "@hacksh/runtime"],
  "@hacksh/context": ["@hacksh/errors", "@hacksh/logging", "@hacksh/runtime"],
  "@hacksh/config": ["@hacksh/errors", "@hacksh/parser"],
  "@hacksh/testing": ["@hacksh/context", "@hacksh/plain-printer", "@hacksh/runtime"],
  "@hacksh/help": ["@hacksh/errors", "@hacksh/parser", "@hacksh/plain-printer", "@hacksh/schema"],
  hacksh: [
    "@hacksh/help",
    "@hacksh/testing",
    "@hacksh/config",
    "@hacksh/context",
    "@hacksh/pipe",
    "@hacksh/logging",
    "@hacksh/errors",
    "@hacksh/schema",
    "@hacksh/parser",
    "@hacksh/plain-printer",
    "@hacksh/pretty-printer",
    "@hacksh/runtime",
  ],
};

export interface BoundaryViolation {
  readonly file: string;
  readonly line?: number;
  readonly message: string;
}

interface PackageManifest {
  readonly name?: unknown;
  readonly private?: unknown;
  readonly exports?: unknown;
  readonly dependencies?: Record<string, unknown>;
  readonly devDependencies?: Record<string, unknown>;
  readonly peerDependencies?: Record<string, unknown>;
  readonly optionalDependencies?: Record<string, unknown>;
}

interface WorkspacePackage {
  readonly name: string;
  readonly dir: string;
  readonly manifestPath: string;
  readonly manifest: PackageManifest;
  readonly declaredInternalDeps: ReadonlySet<string>;
}

interface ExtractedReference {
  readonly typeOnly: boolean;
  readonly specifier: string;
  readonly line: number;
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set(["dist", "node_modules"]);
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInternalPackageName(name: string): boolean {
  return (
    name === "hacksh" || name.startsWith("@hacksh/") || Object.hasOwn(ALLOWED_INTERNAL_DEPS, name)
  );
}

function parseInternalSpecifier(
  specifier: string,
): { readonly packageName: string; readonly subpath: string } | undefined {
  if (specifier === "hacksh") {
    return { packageName: "hacksh", subpath: "." };
  }
  if (specifier.startsWith("hacksh/")) {
    return { packageName: "hacksh", subpath: `./${specifier.slice("hacksh/".length)}` };
  }
  if (specifier.startsWith("@hacksh/")) {
    const parts = specifier.split("/");
    if (parts.length < 2 || !parts[1]) return undefined;
    const packageName = `${parts[0]}/${parts[1]}`;
    const subpath = parts.length > 2 ? `./${parts.slice(2).join("/")}` : ".";
    return { packageName, subpath };
  }
  return undefined;
}

function isSubpathExported(exportsField: unknown, subpath: string): boolean {
  if (typeof exportsField === "string") {
    return subpath === ".";
  }
  if (!isPlainObject(exportsField)) {
    return false;
  }
  const keys = Object.keys(exportsField);
  if (keys.length === 0) return false;
  const hasSubpathKeys = keys.some((key) => key.startsWith("."));
  if (!hasSubpathKeys) {
    return subpath === ".";
  }
  if (Object.hasOwn(exportsField, subpath)) {
    return exportsField[subpath] !== null;
  }
  return false;
}

function lineNumberAt(source: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let i = 0; i < limit; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}

function readStringLiteral(node: unknown): string | undefined {
  if (!isPlainObject(node)) return undefined;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (
    node.type === "TemplateLiteral" &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    const quasi = node.quasis[0];
    if (
      isPlainObject(quasi) &&
      isPlainObject(quasi.value) &&
      typeof quasi.value.cooked === "string"
    ) {
      return quasi.value.cooked;
    }
  }
  if (node.type === "TSLiteralType") {
    return readStringLiteral(node.literal);
  }
  return undefined;
}

function extractReferences(
  filePath: string,
  source: string,
): {
  readonly references: readonly ExtractedReference[];
  readonly parseErrors: readonly string[];
} {
  const parsed = parseSync(filePath, source);
  const parseErrors = parsed.errors.map((error) => error.message);
  const references: ExtractedReference[] = [];

  const record = (specifierNode: unknown, fallbackStart: unknown, typeOnly = false): void => {
    const specifier = readStringLiteral(specifierNode);
    if (specifier === undefined) return;
    const start =
      isPlainObject(specifierNode) && typeof specifierNode.start === "number"
        ? specifierNode.start
        : typeof fallbackStart === "number"
          ? fallbackStart
          : 0;
    references.push({ specifier, typeOnly, line: lineNumberAt(source, start) });
  };

  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isPlainObject(node)) return;

    switch (node.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
      case "ImportExpression":
      case "TSImportType": {
        const typeOnly =
          node.type === "TSImportType" || node.importKind === "type" || node.exportKind === "type";
        if (node.source) record(node.source, node.start, typeOnly);
        if (node.argument) record(node.argument, node.start, typeOnly);
        break;
      }
      case "TSExternalModuleReference":
        if (node.expression) record(node.expression, node.start);
        break;
      case "CallExpression":
        if (
          isPlainObject(node.callee) &&
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          Array.isArray(node.arguments) &&
          node.arguments.length > 0
        ) {
          record(node.arguments[0], node.start);
        }
        break;
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === "type" || key === "start" || key === "end" || key === "loc") continue;
      if (typeof value === "object" && value !== null) {
        visit(value);
      }
    }
  };

  visit(parsed.program);
  return { references, parseErrors };
}

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(fullPath));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }
  files.sort();
  return files;
}

export function checkWorkspaceBoundaries(workspaceRoot: string): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  const packagesDir = path.join(workspaceRoot, "packages");
  let entries: string[];
  try {
    entries = readdirSync(packagesDir).sort();
  } catch {
    violations.push({
      file: packagesDir,
      message: "Missing packages/ directory",
    });
    return violations;
  }

  const packages = new Map<string, WorkspacePackage>();

  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const pkgDir = path.join(packagesDir, entry);
    if (!statSync(pkgDir).isDirectory()) continue;

    const manifestPath = path.join(pkgDir, "package.json");
    let rawManifest: string;
    try {
      rawManifest = readFileSync(manifestPath, "utf8");
    } catch {
      violations.push({
        file: manifestPath,
        message: `Package directory "${entry}" is missing package.json`,
      });
      continue;
    }

    let parsedManifest: unknown;
    try {
      parsedManifest = JSON.parse(rawManifest);
    } catch (error) {
      violations.push({
        file: manifestPath,
        message: `Invalid JSON in package.json: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    if (
      !isPlainObject(parsedManifest) ||
      typeof parsedManifest.name !== "string" ||
      !parsedManifest.name
    ) {
      violations.push({
        file: manifestPath,
        message: `Package directory "${entry}" must declare a string "name" in package.json`,
      });
      continue;
    }

    const pkgName = parsedManifest.name;
    if (!Object.hasOwn(ALLOWED_INTERNAL_DEPS, pkgName)) {
      violations.push({
        file: manifestPath,
        message: `Unknown package "${pkgName}" under packages/${entry}; add it to ALLOWED_INTERNAL_DEPS if intentional`,
      });
      continue;
    }

    if (packages.has(pkgName)) {
      violations.push({
        file: manifestPath,
        message: `Duplicate workspace package name "${pkgName}"`,
      });
      continue;
    }

    const manifest = parsedManifest as PackageManifest;
    const allowedDeps = ALLOWED_INTERNAL_DEPS[pkgName] ?? [];
    const isPublicPackage = pkgName === "hacksh";

    if (!isPublicPackage) {
      if (manifest.private !== true) {
        violations.push({
          file: manifestPath,
          message: `Internal package "${pkgName}" must set "private": true`,
        });
      }
      if (!isPlainObject(manifest.exports)) {
        violations.push({
          file: manifestPath,
          message: `Internal package "${pkgName}" must declare an "exports" map`,
        });
      }
    }

    const declaredInternalDeps = new Set<string>();
    for (const field of DEPENDENCY_FIELDS) {
      const deps = manifest[field];
      if (!isPlainObject(deps)) continue;
      for (const [depName, versionRange] of Object.entries(deps)) {
        if (!isInternalPackageName(depName)) continue;

        if (!isPublicPackage && depName === "hacksh") {
          violations.push({
            file: manifestPath,
            message: `Internal package "${pkgName}" must not depend on public package "hacksh" (in ${field})`,
          });
          continue;
        }

        if (isPublicPackage && depName.startsWith("@hacksh/") && field !== "devDependencies") {
          violations.push({
            file: manifestPath,
            message: `Public package "hacksh" must declare internal package "${depName}" in "devDependencies", not "${field}"`,
          });
        }

        if (!allowedDeps.includes(depName)) {
          violations.push({
            file: manifestPath,
            message: `Package "${pkgName}" is not allowed to depend on "${depName}" (in ${field})`,
          });
        }

        if (versionRange !== "workspace:*") {
          violations.push({
            file: manifestPath,
            message: `Internal dependency "${depName}" in "${pkgName}" (${field}) must use "workspace:*", found ${JSON.stringify(versionRange)}`,
          });
        }

        declaredInternalDeps.add(depName);
      }
    }

    packages.set(pkgName, {
      name: pkgName,
      dir: pkgDir,
      manifestPath,
      manifest,
      declaredInternalDeps,
    });
  }

  for (const pkg of packages.values()) {
    const allowedDeps = ALLOWED_INTERNAL_DEPS[pkg.name] ?? [];
    for (const filePath of listSourceFiles(pkg.dir)) {
      const source = readFileSync(filePath, "utf8");
      const { references, parseErrors } = extractReferences(filePath, source);

      for (const parseError of parseErrors) {
        violations.push({
          file: filePath,
          message: `Failed to parse source file: ${parseError}`,
        });
      }

      for (const { specifier, line, typeOnly } of references) {
        if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
          const resolved = specifier.startsWith(".")
            ? path.resolve(path.dirname(filePath), specifier)
            : path.resolve(specifier);
          if (
            filePath.endsWith(".test.ts") &&
            resolved === path.resolve(workspaceRoot, "scripts/test-support/terminal.ts")
          )
            continue;
          const rel = path.relative(pkg.dir, resolved);
          if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
            violations.push({
              file: filePath,
              line,
              message: `Relative import "${specifier}" escapes package "${pkg.name}"`,
            });
          }
          continue;
        }

        const internalTarget = parseInternalSpecifier(specifier);
        if (!internalTarget) continue;

        const { packageName: targetPkgName, subpath } = internalTarget;

        if (pkg.name === "@hacksh/help" && targetPkgName === "@hacksh/plain-printer" && !typeOnly) {
          violations.push({
            file: filePath,
            line,
            message: "@hacksh/help may only use type-only imports from @hacksh/plain-printer",
          });
          continue;
        }

        if (targetPkgName === pkg.name) {
          if (!isSubpathExported(pkg.manifest.exports, subpath)) {
            violations.push({
              file: filePath,
              line,
              message: `Self-import "${specifier}" targets non-exported subpath "${subpath}" of "${pkg.name}"`,
            });
          }
          continue;
        }

        if (!allowedDeps.includes(targetPkgName)) {
          violations.push({
            file: filePath,
            line,
            message: `Package "${pkg.name}" is not allowed to import "${specifier}" ("${targetPkgName}")`,
          });
          continue;
        }

        if (!pkg.declaredInternalDeps.has(targetPkgName)) {
          violations.push({
            file: filePath,
            line,
            message: `Package "${pkg.name}" imports "${specifier}" without declaring "${targetPkgName}" in package.json`,
          });
        }

        const targetPkg = packages.get(targetPkgName);
        if (!targetPkg) {
          violations.push({
            file: filePath,
            line,
            message: `Package "${pkg.name}" imports "${specifier}", but "${targetPkgName}" does not exist in packages/`,
          });
          continue;
        }

        if (!isSubpathExported(targetPkg.manifest.exports, subpath)) {
          violations.push({
            file: filePath,
            line,
            message: `Import "${specifier}" targets non-exported subpath "${subpath}" of "${targetPkgName}"`,
          });
        }
      }
    }
  }

  return violations;
}

export function formatViolations(
  violations: readonly BoundaryViolation[],
  workspaceRoot?: string,
): string {
  return violations
    .map((violation) => {
      const displayFile = workspaceRoot
        ? path.relative(workspaceRoot, violation.file)
        : violation.file;
      const location =
        violation.line !== undefined ? `${displayFile}:${violation.line}` : displayFile;
      return `${location}: ${violation.message}`;
    })
    .join("\n");
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  const workspaceRoot = process.cwd();
  const violations = checkWorkspaceBoundaries(workspaceRoot);
  if (violations.length > 0) {
    process.stderr.write(`${formatViolations(violations, workspaceRoot)}\n`);
    process.exitCode = 1;
  }
}

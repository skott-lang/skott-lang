import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

/**
 * Dependency-rule lint (architecture-base "Dependency rules"). Parses imports
 * with the TypeScript compiler API so type-only edges are distinguished from
 * runtime edges exactly (`import type`, inline `type` specifiers, re-exports,
 * dynamic import()). Exits non-zero naming each forbidden edge.
 *
 * Scope: only the src trees of packages/<pkg> and of site are scanned — the
 * production import graph. `test/` files are exempt by design: tests may
 * import across packages for assertions that must not ship (e.g.
 * transpiler's test asserting its local SCHEMA_VERSION equals protocol's).
 * Later stories must not rely on a forbidden edge hiding in a test file to
 * reach production code; move the assertion, not the edge.
 */

const PACKAGES = [
  "protocol",
  "transpiler",
  "compiler-adapter",
  "policy-sandbox",
  "cli",
  "mcp",
  "jeeves",
  "translate",
  "bench",
] as const;

type Pkg = (typeof PACKAGES)[number] | "site";

/** Allowed repo-internal edges (same-package imports always allowed). */
const ALLOWED: Record<Pkg, readonly Pkg[]> = {
  protocol: [],
  transpiler: ["protocol"], // type-only, enforced below
  "compiler-adapter": ["protocol", "policy-sandbox"],
  "policy-sandbox": ["protocol"],
  cli: [
    "protocol",
    "transpiler",
    "compiler-adapter",
    "policy-sandbox",
    "jeeves",
    "mcp",
    "translate",
    "bench",
  ],
  mcp: ["protocol", "cli", "policy-sandbox"],
  jeeves: ["protocol", "policy-sandbox"],
  translate: ["protocol"],
  bench: ["protocol", "policy-sandbox", "compiler-adapter", "transpiler", "jeeves"],
  site: ["protocol"],
};

/**
 * Spawning policy (E02-S07 INTERIM-UNSAFE one-call-site rule): the
 * child-process module is importable only in `policy-sandbox` (any file)
 * and in the cli ssh/rsync wrapper file `packages/cli/src/remote.ts`.
 * Everywhere else — including other cli files — it is forbidden.
 */
const CHILD_PROCESS_OK_FILES: ReadonlySet<string> = new Set(["packages/cli/src/remote.ts"]);

function childProcessAllowed(file: string): boolean {
  const from = packageOf(file);
  return from === "policy-sandbox" || CHILD_PROCESS_OK_FILES.has(file);
}

export interface SourceFileEntry {
  /** Repo-relative path, e.g. "packages/transpiler/src/index.ts". */
  file: string;
  source: string;
}

function packageOf(file: string): Pkg | null {
  const parts = file.split(/[\\/]/);
  if (parts[0] === "packages") {
    const name = parts[1];
    if (name !== undefined && (PACKAGES as readonly string[]).includes(name)) {
      return name as Pkg;
    }
    return null;
  }
  if (parts[0] === "site") return "site";
  return null;
}

/** Map a module specifier in `fromFile` to a repo package, or null if external. */
function resolveSpecifier(spec: string, fromFile: string): Pkg | null {
  if (spec.startsWith("@skott-lang/")) {
    const name = spec.slice("@skott-lang/".length).split("/")[0];
    if (name !== undefined && (PACKAGES as readonly string[]).includes(name)) {
      return name as Pkg;
    }
    return null;
  }
  if ((PACKAGES as readonly string[]).includes(spec)) return spec as Pkg;
  if (spec.startsWith(".") || spec.startsWith("/")) {
    // Resolve against the importing file's directory, then find its package.
    const slash = Math.max(fromFile.lastIndexOf("/"), fromFile.lastIndexOf("\\"));
    const dir = slash >= 0 ? fromFile.slice(0, slash) : "";
    const joined = resolve(`/${dir}`, spec).slice(1).split(sep).join("/");
    const targetPkg = packageOf(joined);
    // `joined` may still be an intermediate path with ../ segments already
    // normalised by resolve(); exact package detection suffices here.
    return targetPkg;
  }
  return null;
}

interface ImportEdge {
  specifier: string;
  typeOnly: boolean;
}

function collectImports(sourceText: string, file: string): ImportEdge[] {
  const sf = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const edges: ImportEdge[] = [];
  const isTypeOnlyBindings = (clause: ts.ImportClause | undefined): boolean => {
    if (clause === undefined) return false;
    if (clause.isTypeOnly) return true;
    const nb = clause.namedBindings;
    if (nb !== undefined && ts.isNamespaceImport(nb)) return false;
    if (nb !== undefined && ts.isNamedImports(nb)) {
      // Type-only only when every specifier is marked `type`.
      return nb.elements.length > 0 && nb.elements.every((el) => el.isTypeOnly);
    }
    return false; // default import is a runtime import
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      edges.push({
        specifier: node.moduleSpecifier.text,
        typeOnly: isTypeOnlyBindings(node.importClause),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      edges.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      node.arguments[0] !== undefined
    ) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
        edges.push({ specifier: arg.text, typeOnly: false });
      } else {
        // Non-literal dynamic import: the specifier cannot be checked
        // statically, so it fails closed (a computed "node:child_process"
        // must never be able to hide behind import(expr)).
        edges.push({ specifier: "<non-literal dynamic import>", typeOnly: false });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return edges;
}

/** Return one violation string per forbidden edge, naming `from -> to`. */
export function checkFiles(entries: readonly SourceFileEntry[]): string[] {
  const violations: string[] = [];
  for (const entry of entries) {
    const from = packageOf(entry.file);
    if (from === null) continue;
    for (const edge of collectImports(entry.source, entry.file)) {
      const spec = edge.specifier;
      if (spec === "<non-literal dynamic import>") {
        violations.push(
          `${entry.file}: non-literal dynamic import is forbidden (specifier cannot be checked)`,
        );
        continue;
      }
      if (
        (spec === "node:child_process" || spec === "child_process") &&
        !childProcessAllowed(entry.file)
      ) {
        violations.push(`${entry.file}: ${from} -> node:child_process is forbidden`);
        continue;
      }
      const to = resolveSpecifier(spec, entry.file);
      if (to === null || to === from) continue;
      if (!ALLOWED[from].includes(to)) {
        violations.push(`${entry.file}: ${from} -> ${to} is forbidden (${spec})`);
      } else if (from === "transpiler" && to === "protocol" && !edge.typeOnly) {
        violations.push(
          `${entry.file}: transpiler -> protocol must be type-only (import type), got runtime import (${spec})`,
        );
      }
    }
  }
  return violations;
}

function collectTree(root: string): SourceFileEntry[] {
  const entries: SourceFileEntry[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|mts|cts)$/.test(name)) {
        entries.push({
          file: relative(root, full).split(sep).join("/"),
          source: readFileSync(full, "utf8"),
        });
      }
    }
  };
  // A missing tree is the only tolerated absence (package not scaffolded /
  // no site sources yet). Any scan failure INSIDE an existing tree
  // propagates: silently truncating the scan could pass a forbidden
  // edge that was never read (same fail-open class as cap F1).
  for (const pkg of PACKAGES) {
    const dir = join(root, "packages", pkg, "src");
    if (existsSync(dir)) walk(dir);
  }
  const siteSrc = join(root, "site", "src");
  if (existsSync(siteSrc)) walk(siteSrc);
  return entries;
}

export function main(argv: readonly string[]): number {
  const root = resolve(argv[0] ?? ".");
  const violations = checkFiles(collectTree(root));
  if (violations.length > 0) {
    for (const v of violations) console.error(`[check-deps] ${v}`);
    console.error(`[check-deps] ${violations.length} forbidden edge(s)`);
    return 1;
  }
  console.log("[check-deps] ok");
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  process.exit(main(process.argv.slice(2)));
}

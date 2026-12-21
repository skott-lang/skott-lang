import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * The ONE compiler-tree convention (E02-S08 backlog (c)): a tree path
 * may name either the Bazel workspace root itself (the directory
 * containing `MODULE.bazel` — the wrapper's `SKOTT_COMPILER_TREE`
 * shape on r38) or its parent (the checked-out repo root, whose
 * `rattle/` subdir is the workspace). Every consumer — the check
 * crate generation, the MODULE.bazel guard, the setup seed binary —
 * resolves through {@link workspaceRootOf} so the shapes can never
 * desync again (setup previously seeded `<ws>/rattle/build/rattle`
 * under the wrapper env and refused exit 3 while check worked).
 */
export function workspaceRootOf(tree: string): string {
  if (existsSync(join(tree, "MODULE.bazel"))) return tree;
  const nested = join(tree, "rattle");
  if (existsSync(join(nested, "MODULE.bazel"))) return nested;
  return tree;
}

/**
 * The built `rattle` binary under a tree in either shape: the
 * workspace root normally holds `build/rattle` (r38-gate convention:
 * `SKOTT_COMPILER_TREE=<checkout>/rattle`, binary beside it at
 * `build/rattle`); a legacy parent-shaped tree without a nested
 * `MODULE.bazel` keeps its `<tree>/rattle/build/rattle` seed. When
 * neither exists the workspace-root candidate is returned so the
 * caller's error names the canonical path.
 */
export function seedBinaryPathOf(tree: string): string {
  const workspaceCandidate = join(workspaceRootOf(tree), "build", "rattle");
  if (existsSync(workspaceCandidate)) return workspaceCandidate;
  const legacy = join(tree, "rattle", "build", "rattle");
  if (existsSync(legacy)) return legacy;
  return workspaceCandidate;
}

/** Exit-3 workspace refusal (the MODULE.bazel guard, moved to the adapter chokepoint). */
export class CompilerWorkspaceError extends Error {
  readonly exitCode = 3 as const;
  constructor(tree: string) {
    super(
      `skott: SKOTT_COMPILER_TREE ${tree} has no MODULE.bazel — point it at the Bazel workspace directory containing MODULE.bazel`,
    );
    this.name = "CompilerWorkspaceError";
  }
}

/**
 * Resolve `tree` to its workspace root, throwing
 * {@link CompilerWorkspaceError} (exit 3) when neither the tree nor
 * its `rattle/` subdir holds `MODULE.bazel`. Bazel invoked at the
 * parent dies with "must be invoked from within a workspace", which
 * used to surface as an opaque RATTLE-UNCLASSIFIED per column — this
 * guard is the one place that refusal is decided, so CLI, MCP and
 * bench callers through the adapter all get it.
 */
export function assertCompilerWorkspace(tree: string): string {
  const workspace = workspaceRootOf(tree);
  if (!existsSync(join(workspace, "MODULE.bazel"))) throw new CompilerWorkspaceError(tree);
  return workspace;
}

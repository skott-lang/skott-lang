import type { Actor } from "@skott-lang/protocol";
import {
  FIRST_BUILD_MESSAGE,
  ensureCompiler,
  rattleAnthropicAdapter,
  type BuildResult,
  type CheckOptions,
  type CheckResult,
  type EnsureOptions,
  type EnsureResult,
  type SourceInput,
} from "@skott-lang/compiler-adapter";
import { runSandboxed, type GateSeams, type RunResult, type RunSpec } from "@skott-lang/policy-sandbox";

/**
 * Core services shared by cli / mcp / jeeves / bench. Every function
 * takes `actor` explicitly — there is NO default here; only the argv
 * parser defaults `actor: "cli"` (E02-S07 AC5c). Compiler spawns go
 * through the one policy-sandbox call site.
 */
export const CORE_PACKAGE_NAME = "@skott-lang/cli/core" as const;
export { FIRST_BUILD_MESSAGE };

export async function runCompilerStep(
  spec: RunSpec & { actor: Actor },
  seams?: GateSeams,
): Promise<RunResult> {
  return seams !== undefined ? runSandboxed(spec, seams) : runSandboxed(spec);
}

export async function coreCheck(
  args: {
    actor: Actor;
    sources: readonly SourceInput[];
    compiler: Omit<CheckOptions, "actor" | "seams">;
    mode?: "both" | "unproved" | "proved";
    seams?: GateSeams;
  },
): Promise<CheckResult> {
  return rattleAnthropicAdapter.check(args.sources, {
    ...args.compiler,
    actor: args.actor,
    ...(args.mode !== undefined ? { mode: args.mode } : {}),
    ...(args.seams !== undefined ? { seams: args.seams } : {}),
  });
}

export async function coreBuild(
  args: { actor: Actor; source: SourceInput; compiler: Omit<CheckOptions, "actor" | "seams">; seams?: GateSeams },
): Promise<BuildResult> {
  return rattleAnthropicAdapter.build(args.source, {
    ...args.compiler,
    actor: args.actor,
    ...(args.seams !== undefined ? { seams: args.seams } : {}),
  });
}

/**
 * Compiler setup (`skott setup`): a SEPARATE ask-first action. Neither
 * `--yes`-alone-on-a-non-TTY nor `--unsafe-no-sandbox` covers it; setup
 * itself refuses the unsafe flag at the sandbox gate. Here we require
 * an explicit TTY confirmation through the injected seam unless the
 * caller already confirmed on a TTY (`ttyConfirmed`).
 */
export async function coreSetup(args: {
  pin: unknown;
  opts: EnsureOptions;
  ttyConfirmed: boolean;
}): Promise<EnsureResult> {
  if (!args.ttyConfirmed) {
    throw new Error(
      "compiler setup needs its own human confirmation on a TTY; --unsafe-no-sandbox does not cover setup",
    );
  }
  return ensureCompiler(args.pin, args.opts);
}

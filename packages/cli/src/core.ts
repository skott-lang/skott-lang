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
import {
  auditRefusalRecord,
  defaultGateSeams,
  runSandboxed,
  SandboxRefusal,
  type GateSeams,
  type RunResult,
  type RunSpec,
} from "@skott-lang/policy-sandbox";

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
 * itself refuses the unsafe flag at the sandbox gate. This core
 * re-verifies the TTY itself from the gate seams (stdin+stdout TTY and
 * an openable /dev/tty) and requires `actor: "cli"`; a caller-asserted
 * confirmation boolean is never accepted, so a future mcp/jeeves/bench
 * caller cannot assert a TTY confirmation that never happened.
 * Refusals are audited before throwing (exit 4 actor, exit 3 no TTY).
 */
export async function coreSetup(args: {
  pin: unknown;
  opts: EnsureOptions;
  actor: Actor;
  projectRoot: string;
  seams?: GateSeams;
}): Promise<EnsureResult> {
  const seams = args.seams ?? defaultGateSeams();
  const spec: RunSpec = {
    command: "setup",
    argv: ["skott", "setup"],
    projectRoot: args.projectRoot,
    actor: args.actor,
  };
  if (args.actor !== "cli") {
    auditRefusalRecord(spec, seams);
    throw new SandboxRefusal(
      4,
      `compiler setup is honoured only for actor "cli", not "${args.actor}" (INTERIM-UNSAFE)`,
    );
  }
  if (!(seams.stdinIsTTY && seams.stdoutIsTTY && seams.openDevTty())) {
    auditRefusalRecord(spec, seams);
    throw new SandboxRefusal(
      3,
      "compiler setup needs its own human confirmation on a TTY (stdin+stdout TTY and openable /dev/tty); --unsafe-no-sandbox does not cover setup",
    );
  }
  return ensureCompiler(args.pin, args.opts);
}

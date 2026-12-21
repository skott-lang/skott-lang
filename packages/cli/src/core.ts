import { join } from "node:path";
import type { Actor } from "@skott-lang/protocol";
import {
  FIRST_BUILD_MESSAGE,
  ensureCompiler,
  rattleAnthropicAdapter,
  seedBinaryPathOf,
  type BuildResult,
  type CheckOptions,
  type CheckResult,
  type EnsureOptions,
  type EnsureResult,
  type SourceInput,
} from "@skott-lang/compiler-adapter";
import {
  auditAllowRecord,
  auditRefusalRecord,
  defaultGateSeams,
  getJob,
  runSandboxed,
  SandboxRefusal,
  startJob,
  type GateSeams,
  type GetJobOptions,
  type RunResult,
  type RunSpec,
  type StartJobResult,
} from "@skott-lang/policy-sandbox";
import type { JobView } from "@skott-lang/protocol";

/**
 * Core services shared by cli / mcp / jeeves / bench. Every function
 * takes `actor` explicitly — there is NO default here; only the argv
 * parser defaults `actor: "cli"` (E02-S07 AC5c). Compiler spawns go
 * through the one policy-sandbox call site.
 */
export const CORE_PACKAGE_NAME = "@skott-lang/cli/core" as const;
export { FIRST_BUILD_MESSAGE };

/** E03-S04 (R20): start a detached job; returns {jobId} immediately (AC1). The inner command spawns only via policy-sandbox runSandboxed inside the host. */
export function coreStartJob(args: {
  spec: RunSpec & { actor: Actor };
  jobsRoot?: string;
  queueDir?: string;
  host?: string;
}): StartJobResult {
  return startJob({
    spec: args.spec,
    ...(args.jobsRoot !== undefined ? { jobsRoot: args.jobsRoot } : {}),
    ...(args.queueDir !== undefined ? { queueDir: args.queueDir } : {}),
    ...(args.host !== undefined ? { host: args.host } : {}),
  });
}

/** E03-S04: read tier `skott_get_job {jobId, sinceSeq?, severity?, limit?}` (AC2/AC3). */
export function coreGetJob(args: { jobId: string } & GetJobOptions): JobView {
  return getJob(args.jobId, args);
}

export async function runCompilerStep(
  spec: RunSpec & { actor: Actor },
  seams?: GateSeams,
): Promise<RunResult> {
  return seams !== undefined ? runSandboxed(spec, seams) : runSandboxed(spec);
}

export async function coreCheck(args: {
  actor: Actor;
  sources: readonly SourceInput[];
  compiler: Omit<CheckOptions, "actor" | "seams">;
  mode?: "both" | "unproved" | "proved";
  seams?: GateSeams;
}): Promise<CheckResult> {
  return rattleAnthropicAdapter.check(args.sources, {
    ...args.compiler,
    actor: args.actor,
    ...(args.mode !== undefined ? { mode: args.mode } : {}),
    ...(args.seams !== undefined ? { seams: args.seams } : {}),
  });
}

export async function coreBuild(args: {
  actor: Actor;
  source: SourceInput;
  compiler: Omit<CheckOptions, "actor" | "seams">;
  seams?: GateSeams;
}): Promise<BuildResult> {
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
  // E03-S03 AC1 two-phase setup: when a working sandbox exists, the
  // setup action (seed/fetch-build step) runs INSIDE bwrap with the
  // network namespace shared (network on for fetch/toolchain
  // bootstrap), $HOME hidden, and writes only to the cache dir. The
  // sandboxed spawn writes the allow audit record (tier ask-first).
  // Without a sandbox the phase stays unsandboxed behind this same
  // ask-first confirmation, with a printed warning (AC1 otherwise).
  const sandboxOk = seams.sandboxAvailable();
  let spawnAudited = false;
  let opts = args.opts;
  if (sandboxOk && opts.buildCompiler === undefined) {
    // Seed path via the one workspace convention (E02-S08 backlog (c)):
    // a wrapper-shaped workspace root and a parent-shaped checkout
    // root resolve to the same `build/rattle` binary.
    const seedSource =
      opts.seedBinaryFrom ??
      (opts.treeDir !== undefined ? seedBinaryPathOf(opts.treeDir) : undefined);
    if (seedSource !== undefined) {
      const treeDir = opts.treeDir;
      opts = {
        ...opts,
        buildCompiler: async (cacheDir: string) => {
          const dest = join(cacheDir, "rattle");
          const ran = await runSandboxed(
            {
              command: "setup",
              argv: ["/bin/cp", seedSource, dest],
              projectRoot: args.projectRoot,
              actor: "cli",
              network: true,
              cacheDir,
              yes: true,
              readOnlyBinds: [
                ...new Set(
                  [treeDir, join(seedSource, "..", "..")].filter(
                    (p): p is string => p !== undefined,
                  ),
                ),
              ],
            },
            seams,
          );
          spawnAudited = true;
          if (ran.exitCode !== 0) {
            throw new SandboxRefusal(
              3,
              `sandboxed setup seed copy failed (exit ${ran.exitCode}): ${ran.stderr.slice(0, 200)}`,
            );
          }
          return dest;
        },
      };
    }
  }
  if (!sandboxOk) {
    seams.writeStderr(
      "WARNING: no working sandbox on this host — compiler setup (network on) runs UNSANDBOXED behind this ask-first confirmation\n",
    );
  }
  const result = await ensureCompiler(args.pin, opts);
  if (!spawnAudited) {
    // Cache-hit / host-seed paths spawn nothing sandboxed; the ask-first
    // allow decision is still audited exactly once (AC1).
    auditAllowRecord(spec, seams, true);
  }
  return result;
}

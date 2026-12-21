import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  SKOTT_TOOL_NAMES,
  TOOL_DESCRIPTIONS,
  TOOL_SCHEMAS,
  type BenchArm,
  type LlmToolDefinition,
} from "@skott-lang/protocol";
import { buildSandboxArgv, type RunSpec } from "@skott-lang/policy-sandbox";
import { buildCheckSandboxArgvForSource, type CheckOptions } from "@skott-lang/compiler-adapter";
import { armToolchainEnv, type BenchManifest } from "./index.ts";

/**
 * The four arms' tool surface (E05-S04 AC1). Every arm gets the
 * same harness tools with identical schemas: `write_file` and
 * `read_file` (confined to the project root by realpath rules) plus
 * one verifier surface: the 9 MCP tools for `skott` and `rt`
 * (identical definitions — only the prompt's syntax guide differs),
 * `compile_raw` (raw, unparsed compiler text) for `rattle-nomcp`,
 * and `verus_check` (raw Verus output) for `verus`. Verifier tools
 * run through `runSandboxed` (policy-sandbox) with identical bwrap
 * flags for every arm; the verus arm additionally binds the pinned
 * verus binary and z3 read-only inside the sandbox.
 */

export const WRITE_FILE_TOOL = "write_file" as const;
export const READ_FILE_TOOL = "read_file" as const;
export const COMPILE_RAW_TOOL = "compile_raw" as const;
export const VERUS_CHECK_TOOL = "verus_check" as const;

/** Tools every arm shares, with byte-identical schemas. */
export const SHARED_ARM_TOOLS = [READ_FILE_TOOL, WRITE_FILE_TOOL] as const;

/** The 9 MCP tools (protocol `TOOL_SCHEMAS`), shared by the skott and rt arms. */
export const MCP_ARM_TOOLS = SKOTT_TOOL_NAMES;

export const ARM_VERIFIER_TOOLS: Readonly<Record<BenchArm, readonly string[]>> = {
  skott: [...SKOTT_TOOL_NAMES],
  rt: [...SKOTT_TOOL_NAMES],
  "rattle-nomcp": [COMPILE_RAW_TOOL],
  verus: [VERUS_CHECK_TOOL],
};

export const BENCH_ARMS: readonly BenchArm[] = ["skott", "rt", "rattle-nomcp", "verus"];

export const WriteFileInputSchema = z.strictObject({
  path: z.string().min(1),
  content: z.string(),
});
export type WriteFileInput = z.infer<typeof WriteFileInputSchema>;

export const ReadFileInputSchema = z.strictObject({
  path: z.string().min(1),
});
export type ReadFileInput = z.infer<typeof ReadFileInputSchema>;

export const CompileRawInputSchema = z.strictObject({
  paths: z.array(z.string().min(1)).optional(),
  mode: z.enum(["unproved", "proved", "both"]).optional(),
});
export type CompileRawInput = z.infer<typeof CompileRawInputSchema>;

export const VerusCheckInputSchema = z.strictObject({
  paths: z.array(z.string().min(1)).optional(),
});
export type VerusCheckInput = z.infer<typeof VerusCheckInputSchema>;

const writeFileParameters = {
  type: "object",
  properties: {
    path: { type: "string", description: "project-relative path to write" },
    content: { type: "string", description: "complete file content" },
  },
  required: ["path", "content"],
  additionalProperties: false,
} as const;

const readFileParameters = {
  type: "object",
  properties: {
    path: { type: "string", description: "project-relative path to read" },
  },
  required: ["path"],
  additionalProperties: false,
} as const;

const compileRawParameters = {
  type: "object",
  properties: {
    paths: {
      type: "array",
      items: { type: "string" },
      description: "project-relative .rt sources; default: all .rt files in the project",
    },
    mode: { type: "string", enum: ["unproved", "proved", "both"] },
  },
  additionalProperties: false,
} as const;

const verusCheckParameters = {
  type: "object",
  properties: {
    paths: {
      type: "array",
      items: { type: "string" },
      description: "project-relative .rs sources; default: all .rs files in the project",
    },
  },
  additionalProperties: false,
} as const;

function mcpToolDefinition(name: (typeof SKOTT_TOOL_NAMES)[number]): LlmToolDefinition {
  const parameters = z.toJSONSchema(TOOL_SCHEMAS[name].input) as Record<string, unknown>;
  return { name, description: TOOL_DESCRIPTIONS[name], parameters };
}

/**
 * The exact tool definitions one arm receives. `write_file` /
 * `read_file` schemas are the same frozen objects for every arm;
 * the MCP definitions are generated from the protocol schemas, so
 * `skott` and `rt` receive byte-identical verifier tools.
 */
export function armToolDefinitions(arm: BenchArm): LlmToolDefinition[] {
  if (!BENCH_ARMS.includes(arm)) {
    throw new RangeError(`armToolDefinitions: unknown arm ${JSON.stringify(arm)}`);
  }
  const tools: LlmToolDefinition[] = [
    {
      name: WRITE_FILE_TOOL,
      description: "Write a complete file inside the project sandbox (project-relative path).",
      parameters: { ...writeFileParameters },
    },
    {
      name: READ_FILE_TOOL,
      description: "Read a file inside the project sandbox (project-relative path).",
      parameters: { ...readFileParameters },
    },
  ];
  if (arm === "skott" || arm === "rt") {
    for (const name of SKOTT_TOOL_NAMES) tools.push(mcpToolDefinition(name));
  } else if (arm === "rattle-nomcp") {
    tools.push({
      name: COMPILE_RAW_TOOL,
      description:
        "Compile .rt sources with the pinned compiler; returns the raw, unparsed compiler output text.",
      parameters: { ...compileRawParameters },
    });
  } else {
    tools.push({
      name: VERUS_CHECK_TOOL,
      description:
        "Verify .rs sources with the pinned Verus in the sandbox; returns the raw Verus output text.",
      parameters: { ...verusCheckParameters },
    });
  }
  return tools;
}

// ---------------------------------------------------------------------
// Project confinement for write_file / read_file (AC1)
// ---------------------------------------------------------------------

/** Maximum bytes one `read_file` returns (truncated with a marker beyond this). */
export const MAX_READ_FILE_BYTES = 65_536;
/** Maximum bytes one `write_file` accepts. */
export const MAX_WRITE_FILE_BYTES = 262_144;

function realpathExistingPrefix(candidate: string): string {
  let cur = resolve(candidate);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(cur);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(candidate);
      tail.push(cur.slice(parent.length + sep.length));
      cur = parent;
    }
  }
}

/**
 * Resolve a project-relative path under `projectRoot`, refusing
 * absolute paths, `..` segments, empty/NUL paths and any symlink
 * escape (the realpath of the deepest existing prefix must stay
 * inside the real project root). Throws a generic Error naming the
 * refusal class only — never echoes resolved host paths beyond the
 * project the caller already knows.
 */
export function confineProjectPath(
  projectRoot: string,
  requested: string,
): { absolute: string; relative: string } {
  if (typeof requested !== "string" || requested.trim().length === 0) {
    throw new Error("path refused: empty path");
  }
  if (requested.includes("\0")) throw new Error("path refused: NUL byte");
  if (isAbsolute(requested)) throw new Error("path refused: absolute paths are not allowed");
  if (requested.split(/[\\/]+/).some((seg) => seg === "..")) {
    throw new Error("path refused: contains a '..' segment");
  }
  let realRoot: string;
  try {
    realRoot = realpathSync.native(projectRoot);
  } catch (error) {
    console.error("[bench.confineProjectPath] project root unreadable", error);
    throw new Error("path refused: project root is not readable");
  }
  const realCandidate = realpathExistingPrefix(join(realRoot, requested));
  const rel = relative(realRoot, realCandidate);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || rel === "") {
    throw new Error("path refused: resolves outside the project root");
  }
  return { absolute: realCandidate, relative: rel.split(sep).join("/") };
}

export async function readProjectFile(
  projectRoot: string,
  requested: string,
): Promise<{ relative: string; content: string; truncated: boolean }> {
  const { absolute, relative } = confineProjectPath(projectRoot, requested);
  let bytes: Buffer;
  try {
    bytes = await readFile(absolute);
  } catch (error) {
    console.error("[bench.readProjectFile] read failed", error);
    throw new Error(`read_file: cannot read ${relative}`);
  }
  if (bytes.length <= MAX_READ_FILE_BYTES) {
    return { relative, content: bytes.toString("utf8"), truncated: false };
  }
  return {
    relative,
    content: `${bytes.subarray(0, MAX_READ_FILE_BYTES).toString("utf8")}\n[truncated at ${MAX_READ_FILE_BYTES} bytes]`,
    truncated: true,
  };
}

export async function writeProjectFile(
  projectRoot: string,
  requested: string,
  content: string,
): Promise<{ relative: string; bytesWritten: number }> {
  if (typeof content !== "string") throw new TypeError("write_file: content must be a string");
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_WRITE_FILE_BYTES) {
    throw new Error(
      `write_file refused: content is ${bytes} bytes, over the ${MAX_WRITE_FILE_BYTES} byte cap`,
    );
  }
  const { absolute, relative } = confineProjectPath(projectRoot, requested);
  // Re-resolve after creating parent dirs is unnecessary: confine used
  // the deepest existing prefix; mkdir of the parent chain stays under
  // that same real prefix because the tail contains no `..`.
  await mkdir(dirname(absolute), { recursive: true });
  // TOCTOU note: a hostile symlink swapped between the check above
  // and this write could redirect it; the project dir is the agent's
  // own sandbox workspace (single writer), matching the policy-
  // sandbox realpath model. The check is re-run on the final path:
  const recheck = confineProjectPath(projectRoot, relative);
  try {
    await writeFile(recheck.absolute, content, "utf8");
  } catch (error) {
    console.error("[bench.writeProjectFile] write failed", error);
    throw new Error(`write_file: cannot write ${relative}`);
  }
  return { relative, bytesWritten: bytes };
}

// ---------------------------------------------------------------------
// Sandbox specs per arm (AC1 dry-run + default verifier execution)
// ---------------------------------------------------------------------

export interface ArmSandboxOptions {
  projectRoot: string;
  /** Generated-crate target for the rattle-based arms. */
  checkTarget?: string;
  bazelPath?: string;
  /** Project-relative source the verus arm checks in the dry-run template. */
  verusSourcePath?: string;
}

const DEFAULT_CHECK_TARGET = "//tests/skott_e02s07/bench-arm:bench-arm";

/**
 * The `runSandboxed` spec one arm's verifier runs under. Identical
 * bwrap construction for every arm (policy-sandbox `buildSandboxArgv`
 * is the only argv builder); the verus arm binds the pinned verus
 * binary and z3 read-only and sees only the Verus toolchain roots
 * (see `armToolchainEnv`), every other arm sees only the Rattle
 * roots. Actor is `bench` — never the unsafe CLI path.
 */
export function buildArmSandboxSpec(
  manifest: BenchManifest,
  arm: BenchArm,
  opts: ArmSandboxOptions,
): RunSpec {
  if (typeof opts.projectRoot !== "string" || !isAbsolute(opts.projectRoot)) {
    throw new RangeError("buildArmSandboxSpec: projectRoot must be an absolute path");
  }
  const env = armToolchainEnv(manifest, arm);
  if (arm === "verus") {
    return {
      command: "check",
      argv: [manifest.paths.verusBinary, opts.verusSourcePath ?? "main.rs"],
      cwd: opts.projectRoot,
      projectRoot: opts.projectRoot,
      actor: "bench",
      env,
      readOnlyBinds: [manifest.paths.verusBinary, manifest.paths.z3Binary],
      readWriteBinds: [opts.projectRoot],
      timeoutMs: 600_000,
    };
  }
  return {
    command: "check",
    argv: [opts.bazelPath ?? "bazel", "build", opts.checkTarget ?? DEFAULT_CHECK_TARGET],
    cwd: opts.projectRoot,
    projectRoot: opts.projectRoot,
    actor: "bench",
    env,
    readWriteBinds: [opts.projectRoot, join(opts.projectRoot, ".skott", "out")],
    timeoutMs: 600_000,
  };
}

export interface ArmDryRun {
  arm: BenchArm;
  tools: LlmToolDefinition[];
  /** Sandbox argv per verifier tool (the exact argv `runSandboxed` would spawn). */
  sandboxArgv: Record<string, string[]>;
}

export interface DryRunOptions extends ArmSandboxOptions {
  /**
   * Compiler-adapter check options for the rattle-based arms:
   * REQUIRED there, because the executor runs `checkSources`/
   * `buildSource` through the adapter and the dry-run argv is
   * derived from the adapter's own per-source spec builder — a
   * divergent bazel argv is never substituted. The arm toolchain
   * env is injected exactly as the executor injects it.
   */
  compiler?: Omit<CheckOptions, "actor" | "seams" | "runner">;
  /** Representative project-relative source for the per-source argv (defaults per arm inside {@link dryRunArm}). */
  sourcePath?: string;
}

/**
 * AC1 `--dry-run` data for one arm: the tool list it would receive
 * and the sandbox argv each verifier tool would run under. Spawns
 * nothing. Every argv is derived from the SAME spec builder the
 * executor runs: `buildArmSandboxSpec`+policy-sandbox for verus;
 * the compiler-adapter's per-source builder (`checkSources` in
 * both mode runs proved + unproved columns, `buildSource` the
 * proved column) for the rattle-based arms — dry-run argv cannot
 * diverge from executed argv.
 */
export function dryRunArm(manifest: BenchManifest, arm: BenchArm, opts: DryRunOptions): ArmDryRun {
  const tools = armToolDefinitions(arm);
  const sandboxArgv: Record<string, string[]> = {};
  if (arm === "verus") {
    sandboxArgv[VERUS_CHECK_TOOL] = buildSandboxArgv(buildArmSandboxSpec(manifest, arm, opts));
    return { arm, tools, sandboxArgv };
  }
  if (opts.compiler === undefined) {
    throw new RangeError(
      `dryRunArm: compiler options are required for the ${arm} arm -- the executor runs through the compiler-adapter, and a divergent bazel argv must never stand in for it`,
    );
  }
  const compilerOpts: CheckOptions = {
    ...opts.compiler,
    actor: "bench",
    env: { ...armToolchainEnv(manifest, arm), ...(opts.compiler.env ?? {}) },
  };
  // Executor transpiles .skott -> .rt before checkSources, so the
  // representative source is the PREPARED path the adapter crates.
  const sourcePath = opts.sourcePath ?? "main.rt";
  if (arm === "rattle-nomcp") {
    sandboxArgv[COMPILE_RAW_TOOL] = buildCheckSandboxArgvForSource(
      compilerOpts,
      sourcePath,
      "proved",
    );
    sandboxArgv[`${COMPILE_RAW_TOOL}_unproved`] = buildCheckSandboxArgvForSource(
      compilerOpts,
      sourcePath,
      "unproved",
    );
  } else {
    sandboxArgv["skott_check"] = buildCheckSandboxArgvForSource(compilerOpts, sourcePath, "proved");
    sandboxArgv["skott_check_unproved"] = buildCheckSandboxArgvForSource(
      compilerOpts,
      sourcePath,
      "unproved",
    );
    sandboxArgv["skott_build"] = buildCheckSandboxArgvForSource(compilerOpts, sourcePath, "proved");
  }
  return { arm, tools, sandboxArgv };
}

/** Human-readable `--dry-run` output: per arm, its tools and sandbox argv. */
export function formatDryRun(runs: readonly ArmDryRun[]): string {
  const lines: string[] = [];
  for (const run of runs) {
    lines.push(`arm: ${run.arm}`);
    lines.push("tools:");
    for (const tool of run.tools) lines.push(`  - ${tool.name}`);
    for (const [name, argv] of Object.entries(run.sandboxArgv)) {
      lines.push(`sandbox argv (${name}): ${argv.join(" ")}`);
    }
  }
  return lines.join("\n");
}

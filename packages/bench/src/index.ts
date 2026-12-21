import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { z } from "zod";
import { ToolchainPinsSchema, type BenchArm, type ToolchainPins } from "@skott-lang/protocol";
import { BenchModelsSchema, SEED_MEANING } from "./models.ts";

/** Benchmark harness (E05). Run/entry points land in later E05 stories. */
export const PACKAGE_NAME = "@skott-lang/bench" as const;

/**
 * `bench/manifest.json` (E05-S03 AC1/AC6): the pinned Verus release, the
 * Rust toolchain that release requires, z3, the install paths on the run
 * host, the Rattle toolchain roots (a different tree, on the build host),
 * and the recorded quiet-host load threshold. The harness refuses to
 * start when {@link preflightToolchainPins} finds any checksum mismatch.
 */
export const BENCH_MANIFEST_VERSION = 1 as const;

/** Lexically normalize a toolchain path (collapses `..`/`.`/`//`/trailing `/`) so an alias spelling cannot evade the overlap test. Non-absolute paths are refused. Symlink aliasing is out of lexical reach: roots are install-time constants, and this normalization closes every spelling alias. */
export function normalizeToolchainPath(path: string): string {
  if (!posix.isAbsolute(path)) {
    throw new Error(`normalizeToolchainPath: path must be absolute: ${JSON.stringify(path)}`);
  }
  const normalized = posix.normalize(path);
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

const toolchainPathFields = [
  "verusBinary",
  "z3Binary",
  "releaseZip",
  "rustcBinary",
  "verusRustupHome",
  "verusCargoHome",
  "rattleRustupHome",
  "rattleCargoHome",
] as const;

export const ToolchainPathsSchema = z
  .strictObject({
    verusBinary: z.string().min(1),
    z3Binary: z.string().min(1),
    /** Path of the downloaded release zip on the run host. Required: dropping it must not silently drop the zip checksum check (AC1). */
    releaseZip: z.string().min(1),
    rustcBinary: z.string().min(1),
    verusRustupHome: z.string().min(1),
    verusCargoHome: z.string().min(1),
    verusToolchain: z.string().min(1),
    rattleRustupHome: z.string().min(1),
    rattleCargoHome: z.string().min(1),
    rattleToolchain: z.string().min(1),
  })
  .superRefine((p, ctx) => {
    for (const field of toolchainPathFields) {
      const value = p[field];
      if (!posix.isAbsolute(value) || normalizeToolchainPath(value) !== value) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} must be an absolute, normalized path (no .., ., // or trailing /)`,
        });
      }
    }
  });
export type ToolchainPaths = z.infer<typeof ToolchainPathsSchema>;

/**
 * E05-S02 AC2a: frozen syntax-guide pins. The skott guide is
 * generated from the grammar-coverage table, the rt guide is
 * excerpted from Rattle GUIDE.md/REFERENCE.md, and the verus guide
 * is excerpted from the pinned Verus documentation, all at equal
 * topical scope; each guide's byte size and sha256 are recorded
 * here, and a later size change needs a new tag.
 */
export const GuidePinsSchema = z.strictObject({
  skott: z.strictObject({
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  rt: z.strictObject({
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  verus: z.strictObject({
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});
export type GuidePins = z.infer<typeof GuidePinsSchema>;

/**
 * E05-S02 AC1a: sha256 of each task's frozen per-arm contract
 * attachment (`bench-tasks/<task>/contracts/{skott,rt,verus}`),
 * keyed by task id then arm. The harness stores and compares these
 * hashes so an edited attachment fails the run.
 */
export const ContractHashesSchema = z.record(
  z.string().min(1),
  z.strictObject({
    skott: z.string().regex(/^[0-9a-f]{64}$/),
    rt: z.string().regex(/^[0-9a-f]{64}$/),
    verus: z.string().regex(/^[0-9a-f]{64}$/),
  }),
);
export type ContractHashes = z.infer<typeof ContractHashesSchema>;

export const BenchManifestSchema = z.strictObject({
  manifestVersion: z.literal(BENCH_MANIFEST_VERSION),
  hosts: z.strictObject({
    buildHost: z.string().min(1),
    runHost: z.string().min(1),
  }),
  /** Run runs at a 1-minute load above this use the CPU-seconds fallback (AC3). */
  hostLoadThresholdLoad1m: z.number().positive(),
  /**
   * E05-S01 (SPK11) caps, enforced by the harness, not prose (AC2): the
   * maximum agent repair rounds per run and the maximum task size in
   * lines. Values are set from the SPK11 verdict in
   * `docs/gates/M4-spk11.md`; both are required positive
   * integers — a manifest without either field does not parse.
   */
  maxRounds: z.number().int().positive(),
  maxTaskLines: z.number().int().positive(),
  /** E05-S02 AC2a frozen guide pins (bytes + sha256 per guide). */
  guidePins: GuidePinsSchema,
  /** E05-S02 AC1a frozen contract hashes per task and arm. */
  contractHashes: ContractHashesSchema,
  /**
   * E05-S04 AC5/AC7: exactly 3 user-chosen dated model snapshots
   * with temperature, top_p, reasoning budget and key env-var
   * names. The committed rows are marked `placeholder: true`;
   * {@link assertHarnessRunnable} refuses them (exit 3) until the
   * user chooses real snapshots and sets each key env var.
   */
  models: BenchModelsSchema,
  /** Hard per-run USD cap (E05-S04 AC3); a run reaching it aborts `capped`. */
  perRunCapUsd: z.number().finite().positive(),
  /** "seed" is an independent repetition index, not a provider sampling seed (AC5). */
  seedMeaning: z.literal(SEED_MEANING),
  pins: ToolchainPinsSchema,
  paths: ToolchainPathsSchema,
});
export type BenchManifest = z.infer<typeof BenchManifestSchema>;

/** Thrown by the preflight on any pin mismatch; the run must not start. */
export class ToolchainPinRefusal extends Error {
  readonly mismatches: readonly string[];
  constructor(mismatches: readonly string[]) {
    super(`toolchain pin preflight refused the run: ${mismatches.join("; ")}`);
    this.name = "ToolchainPinRefusal";
    this.mismatches = mismatches;
  }
}

export interface PinCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface PreflightOptions {
  /** Verbatim `rustc -vV` output of the pinned toolchain; hashed and checked. Required: no version-output evidence, no run. */
  rustcVersionOutput: string;
  /** Injectable file hasher (tests, alternate hosts); default streams the real file. */
  sha256File?: (path: string) => Promise<string>;
}

async function defaultSha256File(path: string): Promise<string> {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * AC1 preflight: verify every recorded checksum (release zip, the
 * extracted verus binary, z3, the pinned rustc
 * binary, and the `rustc -vV` output text) plus agreement between the
 * pinned toolchain version and the version output. Collects ALL
 * mismatches, then throws {@link ToolchainPinRefusal} if any check
 * failed — a missing file or a failed read is a mismatch, never a pass.
 */
export async function preflightToolchainPins(
  manifest: BenchManifest,
  options: PreflightOptions,
): Promise<{ checks: PinCheck[] }> {
  const sha256File = options.sha256File ?? defaultSha256File;
  const pins = manifest.pins;
  const paths = manifest.paths;
  const checks: PinCheck[] = [];
  const fileCheck = async (label: string, path: string, want: string): Promise<void> => {
    try {
      const got = await sha256File(path);
      checks.push({
        label,
        ok: got === want,
        detail: got === want ? `${path} sha256 ${got}` : `${path} sha256 ${got} != pinned ${want}`,
      });
    } catch (error) {
      console.error(`[bench.preflightToolchainPins] cannot read ${label} at ${path}`, error);
      checks.push({ label, ok: false, detail: `${path} unreadable (pinned ${want})` });
    }
  };

  await fileCheck("verus-release-zip", paths.releaseZip, pins.verus.releaseZipSha256);
  await fileCheck("verus-binary", paths.verusBinary, pins.verus.binarySha256);
  await fileCheck("z3-binary", paths.z3Binary, pins.z3.sha256);
  await fileCheck("rustc-binary", paths.rustcBinary, pins.rust.rustcSha256);

  const outSha = sha256Text(options.rustcVersionOutput);
  checks.push({
    label: "rustc-version-output",
    ok: outSha === pins.rust.rustcVersionOutputSha256,
    detail:
      outSha === pins.rust.rustcVersionOutputSha256
        ? `rustc -vV sha256 ${outSha}`
        : `rustc -vV sha256 ${outSha} != pinned ${pins.rust.rustcVersionOutputSha256}`,
  });

  const wantVersion = pins.rust.toolchain.split("-")[0] ?? "";
  const versionAgrees =
    wantVersion.length > 0 && options.rustcVersionOutput.includes(`rustc ${wantVersion}`);
  checks.push({
    label: "rustc-version-agreement",
    ok: versionAgrees,
    detail: versionAgrees
      ? `rustc -vV reports ${wantVersion}`
      : `rustc -vV does not report pinned version ${wantVersion}`,
  });

  const mismatches = checks.filter((c) => !c.ok).map((c) => `${c.label}: ${c.detail}`);
  if (mismatches.length > 0) {
    console.error("[bench.preflightToolchainPins] refusing to start", mismatches);
    throw new ToolchainPinRefusal(mismatches);
  }
  return { checks };
}

/**
 * AC6: the environment one arm's sandbox sees. Each arm gets exactly one
 * toolchain root pair: the verus arm sees only the pinned Verus Rust
 * toolchain's RUSTUP_HOME/CARGO_HOME; every other arm sees only the
 * Rattle roots. Overlapping roots are refused (fail closed) so neither
 * arm can ever see the other's toolchain.
 */
export function armToolchainEnv(manifest: BenchManifest, arm: BenchArm): Record<string, string> {
  // Roots are lexically normalized before the overlap test (see normalizeToolchainPath).
  const raw = manifest.paths;
  const p: ToolchainPaths = {
    ...raw,
    verusRustupHome: normalizeToolchainPath(raw.verusRustupHome),
    verusCargoHome: normalizeToolchainPath(raw.verusCargoHome),
    rattleRustupHome: normalizeToolchainPath(raw.rattleRustupHome),
    rattleCargoHome: normalizeToolchainPath(raw.rattleCargoHome),
    verusBinary: normalizeToolchainPath(raw.verusBinary),
  };
  const overlaps = (a: string, b: string): boolean =>
    a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  if (
    overlaps(p.verusRustupHome, p.rattleRustupHome) ||
    overlaps(p.verusCargoHome, p.rattleCargoHome) ||
    overlaps(p.verusRustupHome, p.rattleCargoHome) ||
    overlaps(p.verusCargoHome, p.rattleRustupHome)
  ) {
    throw new Error(
      "armToolchainEnv: verus and rattle toolchain roots overlap; refusing to build an arm env (fail closed)",
    );
  }
  if (arm === "verus") {
    return {
      RUSTUP_HOME: p.verusRustupHome,
      CARGO_HOME: p.verusCargoHome,
      RUSTUP_TOOLCHAIN: p.verusToolchain,
      VERUS_BIN: p.verusBinary,
      PATH: `${p.verusCargoHome}/bin:/usr/bin:/bin`,
    };
  }
  return {
    RUSTUP_HOME: p.rattleRustupHome,
    CARGO_HOME: p.rattleCargoHome,
    RUSTUP_TOOLCHAIN: p.rattleToolchain,
    PATH: `${p.rattleCargoHome}/bin:/usr/bin:/bin`,
  };
}

/** Parse the load averages out of `uptime` output; throws on anything malformed (boundary validation). */
export function parseUptimeLoad(uptimeText: string): {
  load1m: number;
  load5m: number;
  load15m: number;
} {
  const m =
    /load averages?:\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)/.exec(
      uptimeText,
    );
  if (m === null) {
    throw new RangeError(
      `parseUptimeLoad: no load average in ${JSON.stringify(uptimeText.slice(0, 120))}`,
    );
  }
  const load1m = Number(m[1]);
  const load5m = Number(m[2]);
  const load15m = Number(m[3]);
  if (![load1m, load5m, load15m].every((n) => Number.isFinite(n) && n >= 0)) {
    throw new RangeError("parseUptimeLoad: load averages must be finite and non-negative");
  }
  return { load1m, load5m, load15m };
}

/** AC3: above the recorded threshold the CPU-seconds fallback applies. */
export function needsCpuSecondsFallback(load1m: number, thresholdLoad1m: number): boolean {
  if (
    !Number.isFinite(load1m) ||
    load1m < 0 ||
    !Number.isFinite(thresholdLoad1m) ||
    thresholdLoad1m <= 0
  ) {
    throw new RangeError(
      `needsCpuSecondsFallback: invalid load ${load1m} / threshold ${thresholdLoad1m}`,
    );
  }
  return load1m > thresholdLoad1m;
}

export function timingBasisForLoad(
  load1m: number,
  thresholdLoad1m: number,
): "wall" | "cpu-seconds" {
  return needsCpuSecondsFallback(load1m, thresholdLoad1m) ? "cpu-seconds" : "wall";
}

export type { ToolchainPins };

/** E05-S05 cheat checker: fail-closed `checkCheats(run)`, success truth table, flagged-run reporting. */
export {
  checkCheats,
  computeRunSuccess,
  reportRun,
  reportRuns,
  extractFrozenClauses,
  tokenize,
  VERUS_ESCAPE_PATTERNS,
  type CheatContractSyntax,
  type CheatFinding,
  type CheatFindingKind,
  type CheatReportRecord,
  type CheatResult,
  type CheatRunInput,
  type CheatSourceFile,
  type VerusEscapePattern,
} from "./cheat.ts";

/** `bench/results.json` reader (E06-S07): fail-closed parse via the protocol BenchReport schema. */
export { BenchResultsSchema, parseBenchResults, type BenchResults } from "./results.ts";

export {
  BenchModelConfigSchema,
  BenchModelsSchema,
  DatedSnapshotIdSchema,
  HarnessRefusal,
  SEED_MEANING,
  assertHarnessRunnable,
  findModel,
  isDatedSnapshotId,
  recordFirstCallParameters,
  type BenchModelConfig,
  type BenchModels,
  type DatedSnapshotId,
  type FirstCallRecord,
  type HarnessGuardInput,
} from "./models.ts";
export {
  PriceRowSchema,
  PriceTableSchema,
  loadPriceTable,
  lookupPriceRow,
  parsePriceTable,
  priceUsageUsd,
  type PriceRow,
  type PriceTable,
} from "./prices.ts";
export {
  LEDGER_BUCKETS,
  MONTHLY_USD_CAP,
  MonthlyCapRefusal,
  MonthlyLedger,
  MonthlyLedgerEntrySchema,
  MonthlyLedgerFileSchema,
  TokenLedger,
  countLocalTokens,
  monthOf,
  type LedgerBucket,
  type LedgerCallKind,
  type LedgerJson,
  type MonthlyLedgerEntry,
  type MonthlyLedgerFile,
  type MonthlyLedgerOptions,
  type ProviderTotals,
  type RecordCallInput,
} from "./ledger.ts";
export {
  ARM_VERIFIER_TOOLS,
  BENCH_ARMS,
  COMPILE_RAW_TOOL,
  CompileRawInputSchema,
  MAX_READ_FILE_BYTES,
  MAX_WRITE_FILE_BYTES,
  READ_FILE_TOOL,
  SHARED_ARM_TOOLS,
  VERUS_CHECK_TOOL,
  WRITE_FILE_TOOL,
  WriteFileInputSchema,
  ReadFileInputSchema,
  VerusCheckInputSchema,
  armToolDefinitions,
  buildArmSandboxSpec,
  confineProjectPath,
  dryRunArm,
  formatDryRun,
  readProjectFile,
  writeProjectFile,
  type ArmDryRun,
  type ArmSandboxOptions,
  type CompileRawInput,
  type DryRunOptions,
  type ReadFileInput,
  type VerusCheckInput,
  type WriteFileInput,
} from "./arm-tools.ts";
export {
  BENCH_SYSTEM_PROMPT,
  MAX_TOOL_RESULT_CHARS,
  ToolNotWiredError,
  createDefaultToolExecutor,
  extractGuideText,
  runAgentHarness,
  type BenchCompilerConfig,
  type BenchToolExecutor,
  type DefaultExecutorOptions,
  type HarnessRunStatus,
  type RunAgentHarnessOptions,
  type RunOutcome,
  type SandboxRunner,
  type ToolExecuteInput,
  type TranscriptEvent,
} from "./harness.ts";

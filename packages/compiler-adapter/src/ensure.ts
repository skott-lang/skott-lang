import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { CompilerPinSchema, type CompilerPin } from "@skott-lang/protocol";
import { computeCanonicalManifestHash } from "./manifest.ts";
import { seedBinaryPathOf } from "./workspace.ts";

/** Printed before any first compiler build (E02-S07 AC3). */
export const FIRST_BUILD_MESSAGE = "first build: 4-6 h, 32 GiB" as const;

export class EnsureError extends Error {
  readonly exitCode: 2 | 3;
  constructor(exitCode: 2 | 3, message: string) {
    super(message);
    this.name = "EnsureError";
    this.exitCode = exitCode;
  }
}

export interface CacheMarker {
  rev: string;
  sha256: string;
  seededFrom?: string;
  binary?: string;
}

export interface EnsureResult {
  cacheDir: string;
  cacheHit: boolean;
  pin: CompilerPin;
  binary: string | null;
}

export interface EnsureOptions {
  /** Checked-out tree at the pinned rev; hash-verified before any build. */
  treeDir?: string;
  homeDir?: string;
  /** The `--yes` confirmation for the first build. Never implies INTERIM-UNSAFE. */
  yes?: boolean;
  log?: (line: string) => void;
  /**
   * Seam: perform the real first build into `cacheDir` (setup phase).
   * May return the produced binary's path; when it returns void the
   * conventional `join(cacheDir, "rattle")` must exist afterwards.
   * Either way the binary is verified to exist before any cache
   * marker is written — a marker never certifies a missing artifact.
   */
  buildCompiler?: (
    cacheDir: string,
    pin: CompilerPin,
    treeDir: string | undefined,
  ) => Promise<string | void>;
  /**
   * Borrow an already-built `rattle` binary from an existing built tree
   * (read-only copy) after `treeDir` passes the pin hash gate — the r38
   * seeding path, instead of a 4-6 h rebuild. The hash gate always runs
   * on the clean checked-out `treeDir`, never on the built tree.
   */
  seedBinaryFrom?: string;
}

export function compilerCacheDir(sha256: string, homeDir: string = homedir()): string {
  return join(homeDir, ".cache", "skott", "compilers", sha256);
}

function parsePin(input: unknown): CompilerPin {
  const parsed = CompilerPinSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new EnsureError(2, `invalid compiler pin (exit 2): ${detail}`);
  }
  return parsed.data;
}

const REV_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

async function readMarker(cacheDir: string): Promise<CacheMarker | null> {
  try {
    const raw = await readFile(join(cacheDir, "marker.json"), "utf8");
    const marker = JSON.parse(raw) as CacheMarker;
    if (REV_RE.test(marker.rev ?? "") && SHA256_RE.test(marker.sha256 ?? "")) return marker;
    return null;
  } catch {
    return null;
  }
}

/**
 * The one cache chokepoint: a marker counts only when the binary it
 * certifies exists as a file inside this cache dir. Returns the
 * verified binary path, or null (cache miss — never a hit).
 */
async function verifiedBinary(cacheDir: string, marker: CacheMarker): Promise<string | null> {
  if (typeof marker.binary !== "string" || marker.binary.length === 0) return null;
  const rel = relative(cacheDir, marker.binary);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  try {
    return (await stat(marker.binary)).isFile() ? marker.binary : null;
  } catch {
    return null;
  }
}

/**
 * Verify the pin and make the compiler available from the per-rev cache.
 *
 * Order is fail-closed: pin schema (exit 2 on a branch-name rev) -> tree
 * hash vs pin (exit 2 on mismatch, nothing built) -> cache hit -> first
 * build confirmation (exit 3 with {@link FIRST_BUILD_MESSAGE} unless
 * `yes`). Compiler *setup* (fetch/network/first build) is a separate
 * ask-first action; the `--unsafe-no-sandbox` flag never covers it.
 * When `treeDir` holds an already-built tree, seeding copies its
 * `rattle/build/rattle` binary read-only into the cache instead of
 * rebuilding.
 */
export async function ensureCompiler(
  pinInput: unknown,
  opts: EnsureOptions = {},
): Promise<EnsureResult> {
  const pin = parsePin(pinInput);
  const log = opts.log ?? ((line: string) => console.log(line));
  const homeDir = opts.homeDir ?? homedir();
  const cacheDir = compilerCacheDir(pin.sha256, homeDir);

  if (opts.treeDir !== undefined) {
    let actual: string;
    try {
      actual = await computeCanonicalManifestHash(opts.treeDir);
    } catch (error) {
      console.error("[compiler-adapter.ensureCompiler] manifest hash failed", error);
      throw new EnsureError(2, `cannot hash compiler tree at ${opts.treeDir}; refusing to build`);
    }
    if (actual !== pin.sha256) {
      throw new EnsureError(
        2,
        `compiler pin mismatch (exit 2): tree hash ${actual} != pinned sha256 ${pin.sha256}; refusing to build`,
      );
    }
  }

  const existing = await readMarker(cacheDir);
  if (existing !== null && existing.rev === pin.rev && existing.sha256 === pin.sha256) {
    // A hit is re-verified on every use: schema + binary existence.
    // A marker whose artifact is gone is a miss, not a ready compiler.
    const binary = await verifiedBinary(cacheDir, existing);
    if (binary !== null) {
      log(`cache hit: ${cacheDir}`);
      return { cacheDir, cacheHit: true, pin, binary };
    }
    log(`cache marker without a compiler binary in ${cacheDir}; treating as a miss`);
  }

  if (opts.yes !== true) {
    log(FIRST_BUILD_MESSAGE);
    throw new EnsureError(
      3,
      `${FIRST_BUILD_MESSAGE} — re-run with --yes to confirm the first compiler build (cache: ${cacheDir})`,
    );
  }

  await mkdir(cacheDir, { recursive: true });
  let binary: string | null = null;
  if (opts.buildCompiler !== undefined) {
    const produced = await opts.buildCompiler(cacheDir, pin, opts.treeDir);
    binary = typeof produced === "string" ? produced : join(cacheDir, "rattle");
  } else if (opts.treeDir !== undefined || opts.seedBinaryFrom !== undefined) {
    // Seed from an existing built tree, read-only: copy only the binary.
    // The seed path resolves through workspaceRootOf (E02-S08 backlog
    // (c)) so a wrapper-shaped workspace root and a parent-shaped
    // checkout root seed the same binary.
    const sourceBinary = opts.seedBinaryFrom ?? seedBinaryPathOf(opts.treeDir ?? "");
    binary = join(cacheDir, "rattle");
    await copyFile(sourceBinary, binary).catch((error: unknown) => {
      console.error(
        `[compiler-adapter.ensureCompiler] seed copy from ${sourceBinary} failed`,
        error,
      );
      binary = null;
    });
  } else {
    throw new EnsureError(
      3,
      "no checked-out compiler tree supplied and no build seam configured; fetch/setup is a separate ask-first step",
    );
  }
  // Fail closed: no verified artifact, no marker, no "ready".
  if (
    binary === null ||
    (await stat(binary).then(
      (s) => s.isFile(),
      () => false,
    )) !== true
  ) {
    throw new EnsureError(
      3,
      `no compiler binary produced in ${cacheDir}; refusing to mark the cache ready`,
    );
  }
  const marker: CacheMarker = {
    rev: pin.rev,
    sha256: pin.sha256,
    ...(opts.treeDir !== undefined ? { seededFrom: opts.treeDir } : {}),
    binary,
  };
  await writeFile(join(cacheDir, "marker.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
  const written = await readMarker(cacheDir);
  const verified = written !== null ? await verifiedBinary(cacheDir, written) : null;
  if (written === null || verified === null) {
    throw new EnsureError(3, `compiler cache marker/binary missing after build in ${cacheDir}`);
  }
  log(`compiler ready: ${cacheDir}`);
  return { cacheDir, cacheHit: false, pin, binary: verified };
}

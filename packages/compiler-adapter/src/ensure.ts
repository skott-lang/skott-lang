import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CompilerPinSchema, type CompilerPin } from "@skott-lang/protocol";
import { computeCanonicalManifestHash } from "./manifest.ts";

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
  /** Seam: perform the real first build into `cacheDir` (setup phase). */
  buildCompiler?: (cacheDir: string, pin: CompilerPin, treeDir: string | undefined) => Promise<void>;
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

async function readMarker(cacheDir: string): Promise<CacheMarker | null> {
  try {
    const raw = await readFile(join(cacheDir, "marker.json"), "utf8");
    const marker = JSON.parse(raw) as CacheMarker;
    if (typeof marker.rev === "string" && typeof marker.sha256 === "string") return marker;
    return null;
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
export async function ensureCompiler(pinInput: unknown, opts: EnsureOptions = {}): Promise<EnsureResult> {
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
    log(`cache hit: ${cacheDir}`);
    return { cacheDir, cacheHit: true, pin, binary: existing.binary ?? null };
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
    await opts.buildCompiler(cacheDir, pin, opts.treeDir);
  } else if (opts.treeDir !== undefined || opts.seedBinaryFrom !== undefined) {
    // Seed from an existing built tree, read-only: copy only the binary.
    const sourceBinary =
      opts.seedBinaryFrom ?? join(opts.treeDir ?? "", "rattle", "build", "rattle");
    if (existsSync(sourceBinary)) {
      binary = join(cacheDir, "rattle");
      await copyFile(sourceBinary, binary);
    }
  } else {
    throw new EnsureError(
      3,
      "no checked-out compiler tree supplied and no build seam configured; fetch/setup is a separate ask-first step",
    );
  }
  const marker: CacheMarker = {
    rev: pin.rev,
    sha256: pin.sha256,
    ...(opts.treeDir !== undefined ? { seededFrom: opts.treeDir } : {}),
    ...(binary !== null ? { binary } : {}),
  };
  await writeFile(join(cacheDir, "marker.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
  const written = await readMarker(cacheDir);
  if (written === null) {
    throw new EnsureError(3, `compiler cache marker missing after build in ${cacheDir}`);
  }
  log(`compiler ready: ${cacheDir}`);
  return { cacheDir, cacheHit: false, pin, binary: written.binary ?? binary };
}

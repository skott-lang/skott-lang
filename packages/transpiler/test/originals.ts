// Test-only helper: locate the upstream Rattle originals in the
// sha256-verified cache (~/.cache/skott/originals/<rev>/, honouring the
// SKOTT_ORIGINALS_CACHE override that scripts/fetch-originals.sh also
// honours). If an original is missing, the existing fetch helper runs
// exactly once per test process (network read only); a missing or
// sha256-mismatched original fails closed — never a silent skip and never
// a committed copy of an upstream file.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** Repo root: packages/transpiler/test -> ../../.. */
export const repoRoot = join(here, "..", "..", "..");

function compilerRev(): string {
  const toml = readFileSync(join(repoRoot, "skott.toml"), "utf8");
  const inCompiler = toml.split(/^\[/m).find((s) => s.startsWith("compiler]"));
  const m = inCompiler?.match(/rev\s*=\s*"([0-9a-f]{40})"/);
  if (m?.[1] === undefined) throw new Error("[originals] no [compiler] rev in skott.toml");
  return m[1];
}

export const REV = compilerRev();

/** sha256 (hex) -> repo-relative upstream path, from corpus/originals.lock. */
function lockEntries(): Map<string, string> {
  const text = readFileSync(join(repoRoot, "corpus", "originals.lock"), "utf8");
  const map = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = line.match(/^([0-9a-f]{64})\t(.+)$/);
    if (m?.[1] !== undefined && m[2] !== undefined) map.set(m[2], m[1]);
  }
  return map;
}

const LOCK = lockEntries();

export function cacheDir(): string {
  return process.env.SKOTT_ORIGINALS_CACHE ?? join(homedir(), ".cache", "skott", "originals", REV);
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

let ensured = false;

/** Verify every locked original is cached; fetch once per process if not. */
export function ensureOriginals(): string {
  const dir = cacheDir();
  if (ensured) return dir;
  const missing: string[] = [];
  for (const [rel, want] of LOCK) {
    const f = join(dir, rel);
    if (!existsSync(f)) {
      missing.push(rel);
    } else if (sha256File(f) !== want) {
      throw new Error(
        `[originals] sha256 mismatch for cached ${rel}; refusing to use it — delete ${dir} to heal`,
      );
    }
  }
  if (missing.length > 0) {
    const script = join(repoRoot, "scripts", "fetch-originals.sh");
    const res = spawnSync("bash", [script], {
      cwd: repoRoot,
      env: { ...process.env },
      encoding: "utf8",
      timeout: 600_000,
    });
    if (res.error !== undefined || res.status !== 0) {
      throw new Error(
        `[originals] ${missing.length} original(s) missing from ${dir} and fetch-originals.sh failed ` +
          `(status ${String(res.status)}): ${res.stderr ?? res.error?.message ?? "unknown error"}`,
      );
    }
  }
  ensured = true;
  return dir;
}

/** Read the cached upstream original for a first_programs program, verified. */
export function readOriginal(program: string): string {
  const dir = ensureOriginals();
  const rel = `rattle/tests/first_programs/${program}/src/main.rt`;
  const want = LOCK.get(rel);
  if (want === undefined) throw new Error(`[originals] ${rel} is not in corpus/originals.lock`);
  const f = join(dir, rel);
  if (!existsSync(f)) throw new Error(`[originals] ${rel} missing from cache ${dir} after fetch`);
  const got = sha256File(f);
  if (got !== want)
    throw new Error(`[originals] sha256 mismatch for ${rel} (cached ${got} != lock ${want})`);
  return readFileSync(f, "utf8");
}

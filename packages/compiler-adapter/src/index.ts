import type { Diagnostic } from "@skott-lang/protocol";
import { parseRattle3237c149, REV_PREFIX } from "./parsers/3237c149.ts";

/** Rattle compiler driver: pin/ensure, adapter checks, doctor probes, parsers. */
export const PACKAGE_NAME = "@skott-lang/compiler-adapter" as const;

export {
  FIRST_BUILD_MESSAGE,
  EnsureError,
  compilerCacheDir,
  ensureCompiler,
  type CacheMarker,
  type EnsureOptions,
  type EnsureResult,
} from "./ensure.ts";
export { canonicalManifestText, computeCanonicalManifestHash } from "./manifest.ts";
export {
  assertCompilerWorkspace,
  CompilerWorkspaceError,
  seedBinaryPathOf,
  workspaceRootOf,
} from "./workspace.ts";
export {
  SUPPORTED_REV_PREFIX,
  compilerAdapterForRev,
  getCompilerAdapter,
  rattleAnthropicAdapter,
  registerCompilerAdapter,
  registeredCompilerAdapters,
  supportsPinnedRev,
  type CompilerAdapter,
} from "./adapter.ts";
export {
  buildCheckSandboxArgv,
  buildCheckSandboxArgvForSource,
  buildSource,
  checkSources,
  DEFAULT_CHECK_TIMEOUT_MS,
  generateCrateFiles,
  sanitizedCrateName,
  sourceKindOf,
  type BuildResult,
  type CheckOptions,
  type CheckResult,
  type CheckRow,
  type ColumnResult,
  type SandboxRunner,
  type SourceInput,
  type SourceKind,
} from "./check.ts";
export {
  defaultDoctorSeams,
  runDoctor,
  type DoctorCheck,
  type DoctorResult,
  type DoctorSeams,
} from "./doctor.ts";

export {
  Bm25Index,
  NAME_TOKEN_BOOST,
  MAX_STATEMENT_CHARS,
  anttIndexCacheDir,
  anttIndexKey,
  buildAnttRecords,
  buildBm25Index,
  ensureAnttIndex,
  extractAnttRecords,
  findAnttFiles,
  isValidAnttRecords,
  libraryForPath,
  stemToken,
  tokenizeForBm25,
  type AnttRecord,
  type AnttSourceFile,
  type Bm25Hit,
  type EnsureAnttIndexResult,
} from "./antt-index.ts";
export {
  REV_PREFIX,
  COLUMN_UNIT,
  CODE_PARSE,
  CODE_TYPE_BORROW,
  CODE_PROOF_OBLIGATION,
  CODE_BUILD_LINK,
  CODE_UNCLASSIFIED,
  CLASS_HINTS,
  hintForCode,
  parseRattle3237c149,
} from "./parsers/3237c149.ts";

/**
 * Per-rev text parsers: rev prefix → parser. A rev is supported when it
 * starts with a registered prefix. Unknown revs get raw pass-through only
 * (architecture: "Unknown rev -> only raw pass-through diagnostics
 * (RATTLE-UNCLASSIFIED) and a warning").
 */
const PARSERS: Readonly<Record<string, (rev: string, text: string) => Diagnostic[]>> = {
  [REV_PREFIX]: parseRattle3237c149,
};

const UNKNOWN_REV_FILE = "src/main.rt";

/**
 * Parse compiler text for `rev` into protocol diagnostics.
 *
 * Unknown rev: one `RATTLE-UNCLASSIFIED` diagnostic with `raw` equal to the
 * verbatim text (nothing dropped), plus a warning naming the rev on stderr.
 * Known rev but unknown text: the per-rev parser applies the same
 * pass-through rule per unrecognized block (raw = full verbatim text).
 */
export function parseDiagnostics(rev: string, text: string): Diagnostic[] {
  for (const [prefix, parse] of Object.entries(PARSERS)) {
    if (rev.startsWith(prefix)) return parse(rev, text);
  }
  console.warn(
    `[parseDiagnostics] unknown compiler rev ${rev}: no parser registered; ` +
      `returning raw pass-through diagnostics only`,
  );
  return [
    {
      schemaVersion: 1,
      id: `rattle-unclassified-${rev.slice(0, 8)}`,
      severity: "error",
      phase: "build",
      code: "RATTLE-UNCLASSIFIED",
      message: "unclassified compiler output (unknown rev)",
      file: UNKNOWN_REV_FILE,
      span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
      origin: "rt",
      raw: text,
      compiler: { repo: "https://github.com/anthropics/rattle", rev },
    },
  ];
}

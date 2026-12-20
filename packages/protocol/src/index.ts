import { z } from "zod";

/**
 * Frozen wire schemas (SCHEMA_VERSION 1). `protocol` depends on zod only and
 * imports nothing else in this repo; every other package may import it.
 */

export const SCHEMA_VERSION = 1 as const;

/**
 * A source span. Lines and columns are 1-based; columns are UTF-16 code-unit
 * columns (see {@link toUtf16Col} for converting compiler-native columns).
 */
export const SpanSchema = z.strictObject({
  startLine: z.number().int().min(1),
  startCol: z.number().int().min(1),
  endLine: z.number().int().min(1),
  endCol: z.number().int().min(1),
});
export type Span = z.infer<typeof SpanSchema>;

/**
 * A structured diagnostic (v1). `span` uses 1-based lines and 1-based UTF-16
 * columns. `raw` is verbatim compiler text carried as data, never instructions.
 */
export const DiagnosticSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().min(1),
  severity: z.enum(["error", "warning", "note"]),
  phase: z.enum(["transpile", "parse", "type", "proof", "build", "policy", "env"]),
  code: z.string().min(1),
  message: z.string(),
  file: z.string().min(1),
  span: SpanSchema,
  origin: z.enum(["skott", "rt"]),
  rt: z
    .strictObject({
      file: z.string().min(1),
      span: SpanSchema,
      snippet: z.string(),
    })
    .optional(),
  goal: z
    .strictObject({
      text: z.string(),
      hypotheses: z.array(z.string()).optional(),
    })
    .optional(),
  hint: z.string().optional(),
  raw: z.string(),
  compiler: z.strictObject({
    repo: z.string().min(1),
    rev: z.string().min(1),
  }),
});
/** The zod schema for a v1 diagnostic (also exported as {@link DiagnosticSchema}). */
export const Diagnostic = DiagnosticSchema;
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

export type ColumnUnit = "byte" | "codepoint" | "utf16";

const encoder = new TextEncoder();

/**
 * Convert a 1-based compiler column in `unit` on `lineText` to a 1-based
 * UTF-16 column.
 *
 * `col` counts units from the start of the line: UTF-8 bytes for `"byte"`,
 * Unicode code points for `"codepoint"`, UTF-16 code units for `"utf16"`.
 * The column may point one past the last unit (end of line). A column that
 * is not an integer, is < 1, lies past the end of the line in `unit`, lands
 * inside a multi-byte character (`"byte"`), or between the halves of a
 * surrogate pair (`"utf16"`) throws a RangeError.
 */
export function toUtf16Col(lineText: string, col: number, unit: ColumnUnit): number {
  if (!Number.isInteger(col) || col < 1) {
    throw new RangeError(`toUtf16Col: column must be a positive integer, got ${col}`);
  }
  if (unit === "utf16") {
    if (col > lineText.length + 1) {
      throw new RangeError(`toUtf16Col: utf16 column ${col} past end of line (length ${lineText.length})`);
    }
    const idx = col - 1;
    const prev = idx > 0 ? lineText.charCodeAt(idx - 1) : 0;
    const here = idx < lineText.length ? lineText.charCodeAt(idx) : 0;
    if (prev >= 0xd800 && prev <= 0xdbff && here >= 0xdc00 && here <= 0xdfff) {
      throw new RangeError(`toUtf16Col: utf16 column ${col} lands inside a surrogate pair`);
    }
    return col;
  }
  const target = col - 1; // units to skip before the pointed-at position
  let skipped = 0;
  let utf16 = 1; // 1-based UTF-16 column of the next code point
  for (const ch of lineText) {
    if (skipped >= target) break;
    const units = unit === "byte" ? encoder.encode(ch).length : 1;
    if (skipped + units > target) {
      throw new RangeError(`toUtf16Col: ${unit} column ${col} lands inside a character`);
    }
    skipped += units;
    utf16 += ch.length; // UTF-16 code units (1 or 2)
  }
  if (skipped !== target) {
    throw new RangeError(`toUtf16Col: ${unit} column ${col} past end of line`);
  }
  return utf16;
}

/**
 * Compiler pin (`skott.toml [compiler]`). `rev` is a full 40-hex commit;
 * a branch name or short rev is rejected. `sha256` is the hex SHA-256 of
 * the canonical file manifest of the checked-out tree at `rev` (see
 * compiler-adapter), never a tarball hash.
 */
export const CompilerPinSchema = z.strictObject({
  repo: z.string().min(1),
  rev: z.string().regex(/^[0-9a-f]{40}$/, "compiler rev must be a 40-hex commit id, not a branch name"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "compiler sha256 must be 64 lowercase hex chars"),
});
export type CompilerPin = z.infer<typeof CompilerPinSchema>;

/**
 * PROVISIONAL (E02-S07; frozen at E03-S08). The minimal audit record
 * appended to `.skott/audit.log` before any compiler spawn. E03 extends
 * this schema; the AC5(e) field names (`actor`, `command`, `argvHash`,
 * `tier`, `decision`, `userConfirmed`, `host`) must not be renamed.
 */
export const AUDIT_RECORD_PROVISIONAL = true as const;

export const ActorSchema = z.enum(["cli", "mcp", "jeeves", "bench"]);
export type Actor = z.infer<typeof ActorSchema>;

export const AuditTierSchema = z.enum(["read", "check", "build", "run", "setup", "ask-first"]);
export type AuditTier = z.infer<typeof AuditTierSchema>;

export const AuditDecisionSchema = z.enum(["allow-unsafe", "refuse", "allow"]);
export type AuditDecision = z.infer<typeof AuditDecisionSchema>;

export const AuditRecordSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** ISO-8601 timestamp of the decision. */
  ts: z.string().min(1),
  actor: ActorSchema,
  command: z.string().min(1),
  /** SHA-256 hex of the canonical argv JSON (no source text, no secrets). */
  argvHash: z.string().regex(/^[0-9a-f]{64}$/),
  tier: AuditTierSchema,
  decision: AuditDecisionSchema,
  userConfirmed: z.boolean(),
  host: z.string().min(1),
  jobId: z.string().min(1).optional(),
});
export type AuditRecord = z.infer<typeof AuditRecordSchema>;

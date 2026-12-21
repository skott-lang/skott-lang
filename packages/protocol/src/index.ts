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

function spanEndBeforeStart(span: Span): boolean {
  return (
    span.endLine < span.startLine ||
    (span.endLine === span.startLine && span.endCol < span.startCol)
  );
}

/**
 * SourceMap v1 (frozen contract): token-range mapping from a generated
 * `.rt` file back to its `.skott` source. `version` and `schemaVersion`
 * both carry 1 (the AC wording "version 1" and the protocol-wide
 * `schemaVersion` discipline); `kind` is the literal `"skott-rt"`.
 * Columns are 1-based UTF-16 code units; end columns are exclusive
 * (one past the last unit). Segments are sorted by generated position.
 */
export const SourceMapSegmentSchema = z.strictObject({
  genLine: z.number().int().min(1),
  genCol: z.number().int().min(1),
  genEndLine: z.number().int().min(1),
  genEndCol: z.number().int().min(1),
  srcLine: z.number().int().min(1),
  srcCol: z.number().int().min(1),
  srcEndLine: z.number().int().min(1),
  srcEndCol: z.number().int().min(1),
  name: z.string().min(1).optional(),
});
export type SourceMapSegment = z.infer<typeof SourceMapSegmentSchema>;

export const ContractLinkKindSchema = z.enum(["requires", "ensures", "invariant", "decreases"]);
export type ContractLinkKind = z.infer<typeof ContractLinkKindSchema>;

export const ContractLinkSchema = z.strictObject({
  id: z.string().min(1),
  kind: ContractLinkKindSchema,
  srcSpan: SpanSchema,
  genSpan: SpanSchema,
});
export type ContractLink = z.infer<typeof ContractLinkSchema>;

const sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex chars");

export const SourceMapV1Schema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    version: z.literal(SCHEMA_VERSION),
    kind: z.literal("skott-rt"),
    source: z.string().min(1),
    generated: z.string().min(1),
    sourceSha256: sha256HexSchema,
    generatedSha256: sha256HexSchema,
    segments: z.array(SourceMapSegmentSchema),
    contractLinks: z.array(ContractLinkSchema),
  })
  .superRefine((map, ctx) => {
    let prev: SourceMapSegment | null = null;
    for (let i = 0; i < map.segments.length; i++) {
      const seg = map.segments[i]!;
      if (
        seg.genEndLine < seg.genLine ||
        (seg.genEndLine === seg.genLine && seg.genEndCol < seg.genCol) ||
        seg.srcEndLine < seg.srcLine ||
        (seg.srcEndLine === seg.srcLine && seg.srcEndCol < seg.srcCol)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", i],
          message: "segment end precedes its start",
        });
      }
      if (
        prev !== null &&
        (seg.genLine < prev.genLine ||
          (seg.genLine === prev.genLine && seg.genCol < prev.genCol))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", i],
          message: "segments must be sorted by generated position",
        });
      }
      prev = seg;
    }
    for (let i = 0; i < map.contractLinks.length; i++) {
      const link = map.contractLinks[i]!;
      if (spanEndBeforeStart(link.srcSpan) || spanEndBeforeStart(link.genSpan)) {
        ctx.addIssue({
          code: "custom",
          path: ["contractLinks", i],
          message: "contract link span end precedes its start",
        });
      }
    }
  });
export const SourceMapV1 = SourceMapV1Schema;
export type SourceMapV1 = z.infer<typeof SourceMapV1Schema>;

/** Extract the `.rt` text covered by a span (end-exclusive, UTF-16 cols). */
export function spanText(text: string, span: Span): string {
  const lines = text.split("\n");
  const slice = (line: number, from: number, to: number): string => {
    const content = lines[line - 1] ?? "";
    return content.slice(Math.max(0, from - 1), Math.max(0, to - 1));
  };
  if (span.startLine === span.endLine) return slice(span.startLine, span.startCol, span.endCol);
  const parts: string[] = [slice(span.startLine, span.startCol, Number.MAX_SAFE_INTEGER)];
  for (let line = span.startLine + 1; line < span.endLine; line++) {
    parts.push(slice(line, 1, Number.MAX_SAFE_INTEGER));
  }
  parts.push(slice(span.endLine, 1, span.endCol));
  return parts.join("\n");
}

export type MappedRtSpan =
  | { origin: "skott"; span: Span; segment: SourceMapSegment }
  | { origin: "rt"; span: Span; snippet: string };

function posCmp(aLine: number, aCol: number, bLine: number, bCol: number): number {
  if (aLine !== bLine) return aLine - bLine;
  return aCol - bCol;
}

/**
 * Map a generated-`.rt` span back to `.skott` coordinates (AC2): the
 * smallest enclosing segment wins; outside every segment the span is
 * returned untouched with `origin: "rt"` and the `.rt` snippet (from
 * `rtText` when supplied, else `""`). End-exclusive: a point span
 * (start == end) is enclosed when it lies in `[genStart, genEnd)`;
 * a non-empty span must lie within `[genStart, genEnd]`.
 */
export function mapDiagnostic(
  map: SourceMapV1,
  rtSpan: Span,
  rtText?: string,
): MappedRtSpan {
  if (map === null || typeof map !== "object" || !Array.isArray(map.segments)) {
    throw new TypeError("mapDiagnostic: map must be a SourceMapV1 with a segments array");
  }
  for (const [field, value] of [
    ["startLine", rtSpan?.startLine],
    ["startCol", rtSpan?.startCol],
    ["endLine", rtSpan?.endLine],
    ["endCol", rtSpan?.endCol],
  ] as const) {
    if (!Number.isInteger(value) || (value as number) < 1) {
      throw new RangeError(`mapDiagnostic: rtSpan.${field} must be a positive integer`);
    }
  }
  if (spanEndBeforeStart(rtSpan)) {
    throw new RangeError("mapDiagnostic: rtSpan end precedes its start");
  }
  const isPoint = rtSpan.startLine === rtSpan.endLine && rtSpan.startCol === rtSpan.endCol;
  let best: SourceMapSegment | null = null;
  let bestSize: [number, number] | null = null;
  for (const seg of map.segments) {
    const afterStart = posCmp(rtSpan.startLine, rtSpan.startCol, seg.genLine, seg.genCol) >= 0;
    let enclosed: boolean;
    if (isPoint) {
      enclosed =
        afterStart &&
        posCmp(rtSpan.startLine, rtSpan.startCol, seg.genEndLine, seg.genEndCol) < 0;
    } else {
      enclosed =
        afterStart &&
        posCmp(rtSpan.endLine, rtSpan.endCol, seg.genEndLine, seg.genEndCol) <= 0;
    }
    if (!enclosed) continue;
    const size: [number, number] = [seg.genEndLine - seg.genLine, seg.genEndCol - seg.genCol];
    if (
      best === null ||
      bestSize === null ||
      size[0] < bestSize[0] ||
      (size[0] === bestSize[0] && size[1] < bestSize[1])
    ) {
      best = seg;
      bestSize = size;
    }
  }
  if (best !== null) {
    return {
      origin: "skott",
      span: {
        startLine: best.srcLine,
        startCol: best.srcCol,
        endLine: best.srcEndLine,
        endCol: best.srcEndCol,
      },
      segment: best,
    };
  }
  return {
    origin: "rt",
    span: rtSpan,
    snippet: rtText === undefined ? "" : spanText(rtText, rtSpan),
  };
}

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
      throw new RangeError(
        `toUtf16Col: utf16 column ${col} past end of line (length ${lineText.length})`,
      );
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
  rev: z
    .string()
    .regex(/^[0-9a-f]{40}$/, "compiler rev must be a 40-hex commit id, not a branch name"),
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

/**
 * Closed command allow-list (E03-S02; marked for the E03-S08 freeze).
 * A request whose command is outside this enum is refused by policy
 * (exit 4) — there is no free shell and no command string is ever
 * passed to a shell.
 */
export const COMMAND_NAMES = [
  "check",
  "build",
  "run",
  "translate",
  "lookup",
  "lookup-contract",
  "lookup-lemma",
  "pending",
  "audit",
  "explain",
  "doctor",
  "config-get",
  "config-set",
  "version",
  "init",
  "setup",
  "remote-run",
  "remote-tail",
  // NOTE: no "remote-env" — that internal ssh transport probe is a
  // CLI-only dispatch (see cli argv/index), never an agent-facing
  // command: no Decision or PolicyRequest may request it (exit 4).
  "bake",
  "bench",
  "mcp",
] as const;
export const CommandNameSchema = z.enum(COMMAND_NAMES);
export type CommandName = z.infer<typeof CommandNameSchema>;

/** Policy tiers (E03-S02; marked for the E03-S08 freeze). */
export const PolicyTierSchema = z.enum(["read", "code-execution", "ask-first"]);
export type PolicyTier = z.infer<typeof PolicyTierSchema>;

/**
 * Typed remote job specification (E03-S02; marked for the E03-S08
 * freeze). `remote-run` accepts ONLY this object — never a shell
 * string — and unknown keys are refused (strict object). The remote
 * re-validates `command` through the same allow-list.
 */
export const JobSpecSchema = z.strictObject({
  command: CommandNameSchema,
  args: z.array(z.string()),
  jobId: z.string().min(1),
  sessionId: z.string().min(1),
  mode: z.enum(["unproved", "proved", "both"]),
});
export type JobSpec = z.infer<typeof JobSpecSchema>;

/**
 * Result of `policy-sandbox.validate(request)` (E03-S02; marked for
 * the E03-S08 freeze). `exit` 0 = allow, 4 = policy refused,
 * 3 = environment/audit failure (fail closed).
 */
export const PolicyDecisionSchema = z.strictObject({
  allow: z.boolean(),
  exit: z.union([z.literal(0), z.literal(3), z.literal(4)]),
  tier: PolicyTierSchema,
  command: z.string(),
  reason: z.string().optional(),
  userConfirmed: z.boolean().optional(),
});
export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

export const AuditTierSchema = z.enum([
  "read",
  "check",
  "build",
  "run",
  "setup",
  "ask-first",
  "code-execution",
]);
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
  /** Escalation records only (E04-S07): provider name — never content or key. */
  provider: z.string().min(1).optional(),
  /** Escalation records only: estimated tokens (chars/4) for the payload. */
  estimateTokens: z.number().int().min(0).optional(),
  /** Escalation records only: the escalate decision's reason enum value. */
  escalationReason: z.string().min(1).optional(),
});
export type AuditRecord = z.infer<typeof AuditRecordSchema>;

/**
 * PROVISIONAL Job model (E03-S04; frozen at the E02-S11/E03-S08 freeze).
 * Fields are exactly architecture-base.md "### Job model (long builds,
 * R20)"; the marked additions below are fields that text is silent on
 * but the E03-S04 ACs need:
 * - `pid` / `pidStartedAt`: lost-state detection and flock stale-reclaim
 *   (AC3/AC4) need the holder pid and its start time (pid-reuse guard).
 * - `JobProgressEntry.severity`: `skott_get_job` severity filtering (AC2).
 * - `JobView.entries`/`nextSinceSeq`: the get_job delta payload (AC2).
 * No other field is invented.
 */
export const JOB_MODEL_PROVISIONAL = true as const;

/** ErrorObject (architecture-base: MCP tools row). */
export const ErrorObjectSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
  tier: PolicyTierSchema.optional(),
});
export type ErrorObject = z.infer<typeof ErrorObjectSchema>;

export const JobKindSchema = z.enum(["check", "build", "bake", "bench", "setup"]);
export type JobKind = z.infer<typeof JobKindSchema>;

export const JobStateSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "lost",
]);
export type JobState = z.infer<typeof JobStateSchema>;

/** CLI exit table (architecture-base CLI surface): 0 ok, 1 proof/check failed, 2 usage, 3 environment missing, 4 policy refused. */
export const JOB_EXIT_CODES = [0, 1, 2, 3, 4] as const;
export type JobExitCode = (typeof JOB_EXIT_CODES)[number];

export const JobResultSchema = z.strictObject({
  exit: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  diagnostics: z.array(DiagnosticSchema),
  artifacts: z.array(z.string()),
});
export type JobResult = z.infer<typeof JobResultSchema>;

/** One append-only progress entry (`<job>/log.ndjson`); `seq` is strictly increasing per job from 1. */
export const JobProgressEntrySchema = z.strictObject({
  seq: z.number().int().min(1),
  ts: z.string().min(1),
  phase: z.string().min(1),
  pct: z.number().min(0).max(100).optional(),
  lastLine: z.string(),
  severity: z.enum(["info", "error", "warning", "note"]),
});
export type JobProgressEntry = z.infer<typeof JobProgressEntrySchema>;
export type JobEntrySeverity = JobProgressEntry["severity"];

export const JobProgressSchema = z.strictObject({
  seq: z.number().int().min(0),
  phase: z.string().min(1),
  pct: z.number().min(0).max(100).optional(),
  lastLine: z.string(),
});
export type JobProgress = z.infer<typeof JobProgressSchema>;

/** The stored job snapshot (`<job>/job.json`), architecture-base Job model R20. */
export const JobSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().min(1),
  kind: JobKindSchema,
  state: JobStateSchema,
  createdAt: z.string().min(1),
  startedAt: z.string().min(1).optional(),
  endedAt: z.string().min(1).optional(),
  host: z.string().min(1),
  progress: JobProgressSchema,
  result: JobResultSchema.optional(),
  error: ErrorObjectSchema.optional(),
  logPath: z.string().min(1),
  /** Detached host pid (AC-added; see provisional note). */
  pid: z.number().int().positive().optional(),
  /** /proc start-time ticks of `pid` (AC-added; pid-reuse guard for lost/reclaim). */
  pidStartedAt: z.string().min(1).optional(),
});
export type Job = z.infer<typeof JobSchema>;

/** `skott_get_job` payload: the stored Job plus the filtered progress delta (AC2). */
export const JobViewSchema = JobSchema.extend({
  entries: z.array(JobProgressEntrySchema),
  /** seq of the last returned entry (0 when none): pass as next sinceSeq. */
  nextSinceSeq: z.number().int().min(0),
  /** True when `limit` cut the delta (more entries remain after nextSinceSeq). */
  hasMore: z.boolean(),
});
export type JobView = z.infer<typeof JobViewSchema>;

/**
 * `skott version --json` payload (E03-S05 AC3). The remote handshake
 * compares `schemaVersion` and the major.minor of `version`; either
 * mismatch is exit 2 with the install command, never a silent proceed.
 */
export const VersionInfoSchema = z.strictObject({
  version: z.string().min(1),
  schemaVersion: z.literal(SCHEMA_VERSION),
});
export type VersionInfo = z.infer<typeof VersionInfoSchema>;

/**
 * PROVISIONAL (E03-S05; frozen at E03-S08). One NDJSON line of
 * `skott remote-tail --since <seq>` (AC1): `seq` is the job progress
 * seq it resumes from, `ts` its timestamp, and `kind` selects the
 * payload: `progress` (phase/lastLine/pct), `diagnostic`
 * (`diagnostic`), `result` (`result`, terminal), `error` (`error`,
 * terminal when the job is lost/failed). Exactly the fields for the
 * kind are meaningful; unknown keys are refused (strict object).
 */
export const REMOTE_EVENT_PROVISIONAL = true as const;
export const RemoteEventKindSchema = z.enum(["progress", "diagnostic", "result", "error"]);
export type RemoteEventKind = z.infer<typeof RemoteEventKindSchema>;
export const RemoteEventSchema = z.strictObject({
  seq: z.number().int().min(0),
  ts: z.string().min(1),
  kind: RemoteEventKindSchema,
  jobId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  phase: z.string().min(1).optional(),
  pct: z.number().min(0).max(100).optional(),
  lastLine: z.string().optional(),
  severity: JobProgressEntrySchema.shape.severity.optional(),
  diagnostic: DiagnosticSchema.optional(),
  result: JobResultSchema.optional(),
  error: ErrorObjectSchema.optional(),
});
export type RemoteEvent = z.infer<typeof RemoteEventSchema>;

/**
 * Jeeves `Decision` (E04-S02): a discriminated union on `kind` with
 * one closed (strict-object) payload per variant, a common
 * `rationale`, and a display-only `confidence` (never consulted by
 * policy). Unknown kinds, extra keys, and payloads that do not
 * match their kind are rejected by the schema; `lemma-pick` lemma
 * existence is checked separately by {@link validateDecision}
 * against an injected {@link LemmaIndex} (the real AnTT lemma index
 * lands at E03-S06 AC7 and wires in there).
 *
 * The JSON Schema of this union is snapshot-pinned in
 * `packages/protocol/test/decision-snapshot.json` (AC1a): a changed
 * variant fails that snapshot test until the snapshot is
 * re-accepted, so E05 types and the E06 P4 duty list consume this
 * file's shape. E02-S11 adopts the same mechanism for the v1 freeze.
 */
export const DecisionKindSchema = z.enum([
  "command",
  "repair-strategy",
  "lemma-pick",
  "escalate",
  "refuse",
]);
export type DecisionKind = z.infer<typeof DecisionKindSchema>;

/**
 * PROVISIONAL repair-strategy enum (E04-S02). E04-S06 AC3 states the
 * list is closed but does not enumerate its values; this list is the
 * placeholder E04-S06 replaces when it authors the cases, and the
 * snapshot test pins it until then.
 */
export const REPAIR_STRATEGY_PROVISIONAL = true as const;
export const REPAIR_STRATEGIES = [
  "retry-same",
  "fix-syntax",
  "fix-type-error",
  "add-proof-step",
  "search-lemma",
  "simplify-goal",
] as const;
export const RepairStrategySchema = z.enum(REPAIR_STRATEGIES);
export type RepairStrategy = z.infer<typeof RepairStrategySchema>;

/**
 * PROVISIONAL escalate-reason enum (E04-S02). The AC requires an enum
 * but no story enumerates its values yet; E04-S07 owns escalation and
 * replaces this list, pinned by the snapshot until then.
 */
export const ESCALATE_REASON_PROVISIONAL = true as const;
export const ESCALATE_REASONS = [
  "needs-stronger-model",
  "insufficient-context",
  "low-confidence",
  "out-of-scope",
  "policy-risk",
] as const;
export const EscalateReasonSchema = z.enum(ESCALATE_REASONS);
export type EscalateReason = z.infer<typeof EscalateReasonSchema>;

/**
 * AnTT lemma-index lookup injected into Decision validation
 * (E04-S02 AC1). Implementations answer existence only; validation
 * fails closed when no index is supplied for a `lemma-pick`.
 */
export interface LemmaIndex {
  exists(name: string): boolean;
}

const decisionCommon = {
  rationale: z.string(),
  /** Display only: policy never consults confidence (AC2). */
  confidence: z.number().min(0).max(1).optional(),
};

export const DecisionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("command"),
    ...decisionCommon,
    argv: z.array(z.string().min(1)).min(1),
  }),
  z.strictObject({
    kind: z.literal("repair-strategy"),
    ...decisionCommon,
    strategy: RepairStrategySchema,
  }),
  z.strictObject({
    kind: z.literal("lemma-pick"),
    ...decisionCommon,
    lemmas: z.array(z.string().min(1)).min(1).max(10),
  }),
  z.strictObject({ kind: z.literal("escalate"), ...decisionCommon, reason: EscalateReasonSchema }),
  z.strictObject({ kind: z.literal("refuse"), ...decisionCommon }),
]);
export type Decision = z.infer<typeof DecisionSchema>;

/** Alias kept for the E04-S01 JSON-schema builders and consumers. */
export const DecisionUnionSchema = DecisionSchema;
export type DecisionUnion = Decision;

/**
 * Flat (single-object) shape used only for the degraded
 * `response_format` schema (E04-S01 AC1a): no `oneOf`, `minItems`,
 * `maxItems` or `pattern` anywhere. Local validation always uses
 * the discriminated {@link DecisionSchema}, never this flat shape.
 */
export const DecisionFlatSchema = z.strictObject({
  kind: DecisionKindSchema,
  rationale: z.string(),
  confidence: z.number().min(0).max(1).optional(),
  argv: z.array(z.string()).optional(),
  lemmas: z.array(z.string()).optional(),
  strategy: RepairStrategySchema.optional(),
  reason: EscalateReasonSchema.optional(),
});
export type DecisionFlat = z.infer<typeof DecisionFlatSchema>;

export type DecisionValidation = { ok: true; decision: Decision } | { ok: false; reason: string };

/**
 * Validate an untrusted model reply as a Decision (AC1): schema
 * first (unknown kinds / extra keys / mismatched payloads
 * rejected), then — for `lemma-pick` — every lemma must exist in
 * the injected index. No index for a `lemma-pick` fails closed.
 * Never repairs the input.
 */
export function validateDecision(value: unknown, lemmaIndex?: LemmaIndex): DecisionValidation {
  const parsed = DecisionSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}:${i.code}`).join(", ");
    return { ok: false, reason: `decision schema validation failed (${issues})` };
  }
  if (parsed.data.kind === "lemma-pick") {
    if (lemmaIndex === undefined) {
      return { ok: false, reason: "lemma-pick rejected: no lemma index supplied (fail closed)" };
    }
    for (const name of parsed.data.lemmas) {
      let found = false;
      try {
        found = lemmaIndex.exists(name);
      } catch (error) {
        console.error(
          `[protocol.validateDecision] lemma index lookup failed for ${JSON.stringify(name)}`,
          error,
        );
        return {
          ok: false,
          reason: "lemma-pick rejected: lemma index lookup failed (fail closed)",
        };
      }
      if (!found) {
        return { ok: false, reason: `lemma-pick rejected: lemma not in index: ${name}` };
      }
    }
  }
  return { ok: true, decision: parsed.data };
}

/**
 * The single LLM provider abstraction (E04-S07 AC1a), owned by the
 * E04 epic and exported here through protocol so `packages/bench`
 * (E05) consumes this interface instead of building a second one.
 * A provider covers tool calling, provider-reported usage per call,
 * the model snapshot id and the temperature.
 */
export const LlmUsageSchema = z.strictObject({
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cacheReadTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
  reasoningTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0).optional(),
});
export type LlmUsage = z.infer<typeof LlmUsageSchema>;

export const LlmMessageSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
  toolCallId: z.string().min(1).optional(),
});
export type LlmMessage = z.infer<typeof LlmMessageSchema>;

export const LlmToolDefinitionSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()),
});
export type LlmToolDefinition = z.infer<typeof LlmToolDefinitionSchema>;

export const LlmToolCallSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  arguments: z.unknown(),
});
export type LlmToolCall = z.infer<typeof LlmToolCallSchema>;

export interface LlmCompletionRequest {
  messages: readonly LlmMessage[];
  tools?: readonly LlmToolDefinition[];
  /** Sampling temperature; the provider's configured temperature applies when unset. */
  temperature?: number;
  signal?: AbortSignal;
}

export interface LlmCompletionResult {
  text: string;
  toolCalls: readonly LlmToolCall[];
  /** Provider-reported usage for this single call (never a local estimate). */
  usage: LlmUsage;
  /** Dated snapshot id of the model that answered, as reported by the provider. */
  modelSnapshotId: string;
  temperature: number;
}

export interface LlmProvider {
  /** Provider name shown in escalation previews (e.g. `anthropic`). */
  readonly provider: string;
  /** Dated model snapshot id this provider is pinned to. */
  readonly modelSnapshotId: string;
  /** Configured sampling temperature. */
  readonly temperature: number;
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResult>;
}

/**
 * Full JSON Schema for `response_format` (carries `oneOf`/`maxItems`).
 * zod v4 emits `anyOf` for unions; it is renamed to `oneOf` here
 * because the variants are discriminated by a const `kind`, so
 * exactly one variant can match — and `oneOf` is the feature the
 * E04-S01 AC1a degrade probe exercises against real servers.
 */
export function decisionJsonSchema(): Record<string, unknown> {
  const rename = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rename);
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node)) {
        out[key === "anyOf" ? "oneOf" : key] = rename(value);
      }
      return out;
    }
    return node;
  };
  return rename(z.toJSONSchema(DecisionUnionSchema)) as Record<string, unknown>;
}

/** Flat JSON Schema fallback (no `oneOf`/`minItems`/`pattern`); zod discriminated validation still gates the reply. */
export function decisionFlatJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(DecisionFlatSchema) as Record<string, unknown>;
}

/** `skott_get_job` input (architecture MCP table: `{jobId, sinceSeq?, severity?, limit?}`). */
export const GetJobInputSchema = z.strictObject({
  jobId: z.string().min(1),
  sinceSeq: z.number().int().min(0).optional(),
  severity: JobProgressEntrySchema.shape.severity.optional(),
  limit: z.number().int().positive().optional(),
});
export type GetJobInput = z.infer<typeof GetJobInputSchema>;

import { z } from "zod";

/** Re-exported so composition roots (mcp) build union tool-output schemas from the one pinned zod without a second copy. */
export { z };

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

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex chars");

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
        (seg.genLine < prev.genLine || (seg.genLine === prev.genLine && seg.genCol < prev.genCol))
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
  | {
      origin: "skott";
      span: Span;
      segment: SourceMapSegment;
      /**
       * Set when the span was redirected to a contract clause via the
       * proof-goal line (see {@link mapDiagnostic} options): `span` is
       * then the contract link's `srcSpan`, and `segment` is the
       * smallest segment enclosing the link's generated start.
       */
      contractLink?: ContractLink;
      /**
       * True when a proof goal was supplied but no contract clause
       * could be pinpointed from it (proposition matched zero or
       * several `genSpan` texts): `span` is then the ordinary segment
       * mapping (the function head). Callers surface this so the user
       * can see the clause was not pinpointed, instead of a guess.
       */
      goalUnmatched?: boolean;
    }
  | { origin: "rt"; span: Span; snippet: string };

/** Options for {@link mapDiagnostic}'s proof-goal redirect. */
export interface MapDiagnosticOptions {
  /**
   * `Diagnostic.goal.text` (`goal <name>, line <n> : …`) for proof
   * diagnostics. The compiler points such a diagnostic's span at the
   * function head, while the goal line names a generated line inside
   * the function; the failing contract clause is the `contractLinks`
   * entry for that function.
   */
  goalText?: string | undefined;
}

function goalLineOf(goalText: string): number | null {
  const m = /\bline\s+(\d+)\s*:/.exec(goalText);
  if (!m) return null;
  const n = Number.parseInt(m[1] ?? "", 10);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function linkSize(link: ContractLink): [number, number] {
  return [
    link.genSpan.endLine - link.genSpan.startLine,
    link.genSpan.endCol - link.genSpan.startCol,
  ];
}

function normalizeWs(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The proposition inside `goal … : ⟦…⟧ …`, whitespace-normalised. */
function goalPropositionOf(goalText: string): string | null {
  const m = /\u27e6([\s\S]*?)\u27e7/.exec(goalText);
  if (!m) return null;
  const prop = normalizeWs(m[1] ?? "");
  return prop.length > 0 ? prop : null;
}

const IDENT_CHAR = /[0-9A-Za-z_]/;

/**
 * Boundary-aware containment: `result ≡ 3` must not match inside
 * `result ≡ 30`. Both texts are whitespace-normalised first.
 */
function propositionIn(genText: string, prop: string): boolean {
  let from = 0;
  for (;;) {
    const i = genText.indexOf(prop, from);
    if (i < 0) return false;
    const before = i > 0 ? genText[i - 1]! : "";
    const after = genText[i + prop.length] ?? "";
    if (!IDENT_CHAR.test(before) && !IDENT_CHAR.test(after)) return true;
    from = i + 1;
  }
}

/**
 * Pick the contract clause a proof goal belongs to, never by position:
 * (1) the link whose `genSpan` contains the goal line wins (smallest
 * such span); (2) otherwise the goal's proposition text must match
 * exactly one candidate link's lowered `genSpan` text (whitespace-
 * normalised) — the candidate links of the diagnostic's function
 * (generated at/after the head span, ending at/before the goal line
 * when one is known). Zero or several matches pinpoint nothing.
 */
function contractLinkForGoal(
  map: SourceMapV1,
  rtSpan: Span,
  goalText: string,
  goalLine: number | null,
  rtText: string | undefined,
): ContractLink | null {
  const links = Array.isArray(map.contractLinks) ? map.contractLinks : [];
  if (goalLine !== null) {
    const containing = links.filter(
      (l) => l.genSpan.startLine <= goalLine && goalLine <= l.genSpan.endLine,
    );
    if (containing.length > 0) {
      let best = containing[0]!;
      for (const l of containing.slice(1)) {
        if (
          linkSize(l)[0] < linkSize(best)[0] ||
          (linkSize(l)[0] === linkSize(best)[0] && linkSize(l)[1] < linkSize(best)[1])
        )
          best = l;
      }
      return best;
    }
  }
  if (rtText === undefined) return null;
  const prop = goalPropositionOf(goalText);
  if (prop === null) return null;
  const candidates = links.filter(
    (l) =>
      l.genSpan.startLine >= rtSpan.startLine &&
      (goalLine === null || l.genSpan.endLine <= goalLine),
  );
  const matches = candidates.filter((l) =>
    propositionIn(normalizeWs(spanText(rtText, l.genSpan)), prop),
  );
  return matches.length === 1 ? matches[0]! : null;
}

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
  options?: MapDiagnosticOptions,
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
  if (options?.goalText !== undefined && typeof options.goalText !== "string") {
    throw new TypeError("mapDiagnostic: options.goalText must be a string");
  }
  const isPoint = rtSpan.startLine === rtSpan.endLine && rtSpan.startCol === rtSpan.endCol;
  let best: SourceMapSegment | null = null;
  let bestSize: [number, number] | null = null;
  for (const seg of map.segments) {
    const afterStart = posCmp(rtSpan.startLine, rtSpan.startCol, seg.genLine, seg.genCol) >= 0;
    let enclosed: boolean;
    if (isPoint) {
      enclosed =
        afterStart && posCmp(rtSpan.startLine, rtSpan.startCol, seg.genEndLine, seg.genEndCol) < 0;
    } else {
      enclosed =
        afterStart && posCmp(rtSpan.endLine, rtSpan.endCol, seg.genEndLine, seg.genEndCol) <= 0;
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
  // Proof-goal redirect: a proof diagnostic's span is the function
  // head, which would send the user to the wrong line. When a goal
  // line is supplied, the primary .skott span is the failing contract
  // clause (its `srcSpan`); the smallest segment enclosing the link's
  // generated start accompanies it, and the original head span stays
  // available to callers via the diagnostic's `rt` field.
  const goalText = options?.goalText;
  const goalLine = goalText !== undefined ? goalLineOf(goalText) : null;
  let goalUnmatched = false;
  if (goalText !== undefined) {
    const link = contractLinkForGoal(map, rtSpan, goalText, goalLine, rtText);
    if (link !== null) {
      let seg: SourceMapSegment | null = null;
      let segSize: [number, number] | null = null;
      for (const s of map.segments) {
        const encloses =
          posCmp(link.genSpan.startLine, link.genSpan.startCol, s.genLine, s.genCol) >= 0 &&
          posCmp(link.genSpan.startLine, link.genSpan.startCol, s.genEndLine, s.genEndCol) < 0;
        if (!encloses) continue;
        const size: [number, number] = [s.genEndLine - s.genLine, s.genEndCol - s.genCol];
        if (
          seg === null ||
          segSize === null ||
          size[0] < segSize[0] ||
          (size[0] === segSize[0] && size[1] < segSize[1])
        ) {
          seg = s;
          segSize = size;
        }
      }
      if (seg !== null) {
        return { origin: "skott", span: { ...link.srcSpan }, segment: seg, contractLink: link };
      }
    }
    // A goal was supplied but no clause was pinpointed: fall through
    // to the ordinary segment mapping and mark it, never guess.
    goalUnmatched = true;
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
      ...(goalUnmatched ? { goalUnmatched: true } : {}),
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
 * `skott.toml` (v1, frozen E02-S11). Every section is optional —
 * real project files are partial (init writes only `[language]` +
 * `[compiler]`; readers tolerate a missing file/section) — but a
 * section that IS present is strict: unknown keys are rejected and
 * the parse error names the offending key (AC3). Section shapes
 * follow architecture-base "skott.toml (v1)" plus the keys the code
 * already reads (`[remote].host/dir`, `[escalation].allow`);
 * `[escalation].provider`/`apiKeyEnv` live in the user
 * `~/.config/skott/config.toml`, never here. Value-safety rules
 * beyond shape (ssh-host syntax, absolute remote dir, edition
 * allow-list) stay with their existing readers in `packages/cli`.
 */
export const SkottProjectSchema = z.strictObject({
  name: z.string().min(1).optional(),
  sources: z.array(z.string().min(1)).optional(),
  out: z.string().min(1).optional(),
});
export type SkottProject = z.infer<typeof SkottProjectSchema>;

export const SkottLanguageSchema = z.strictObject({
  edition: z.string().min(1).optional(),
});
export type SkottLanguage = z.infer<typeof SkottLanguageSchema>;

export const SkottRemoteSchema = z.strictObject({
  host: z.string().min(1).optional(),
  /** Executing host for `skott run`; may differ from the build `host`. */
  runHost: z.string().min(1).optional(),
  dir: z.string().min(1).optional(),
  cpuset: z
    .string()
    .regex(/^\d+(-\d+)?(,\d+(-\d+)?)*$/, 'cpuset must be a taskset list like "0-23"')
    .optional(),
});
export type SkottRemote = z.infer<typeof SkottRemoteSchema>;

export const SkottPolicySchema = z.strictObject({
  allowWriteOutsideProject: z.boolean().optional(),
  // May only be tightened per project (architecture-base): the only
  // v1 value is "off"; anything else needs a schema bump.
  network: z.enum(["off"]).optional(),
});
export type SkottPolicy = z.infer<typeof SkottPolicySchema>;

export const SkottAuditSchema = z.strictObject({
  /** Trusted-boundary allow-list read by `skott_audit_proof` (E03-S06). */
  trusted: z.array(z.string().min(1)).optional(),
});
export type SkottAudit = z.infer<typeof SkottAuditSchema>;

export const SkottEscalationSchema = z.strictObject({
  allow: z.boolean().optional(),
});
export type SkottEscalation = z.infer<typeof SkottEscalationSchema>;

export const SkottTomlSchema = z.strictObject({
  /** Carried by the JSON-form example instance; TOML files omit it. */
  schemaVersion: z.literal(SCHEMA_VERSION).optional(),
  project: SkottProjectSchema.optional(),
  language: SkottLanguageSchema.optional(),
  compiler: CompilerPinSchema.optional(),
  remote: SkottRemoteSchema.optional(),
  policy: SkottPolicySchema.optional(),
  audit: SkottAuditSchema.optional(),
  escalation: SkottEscalationSchema.optional(),
});
export type SkottToml = z.infer<typeof SkottTomlSchema>;

/**
 * Parse `skott.toml` text into {@link SkottToml}. This is a strict
 * subset parser (no new TOML dependency): `[section]` headers, bare
 * `key = value` lines, basic/literal strings, integers, booleans and
 * arrays thereof (multi-line arrays and trailing commas included),
 * `#` comments. Anything outside the subset — floats, inline
 * tables, bare words, duplicate keys/sections — is a `SyntaxError`
 * naming the line/key; schema violations (unknown key, wrong type)
 * are also `SyntaxError`s naming the offending key path, so callers
 * fail closed with one error kind at this boundary. Never returns a
 * partially-parsed config.
 */
export function parseSkottToml(text: string): SkottToml {
  try {
    return SkottTomlSchema.parse(parseTomlSubset(text));
  } catch (error) {
    if (error instanceof SyntaxError) throw error;
    if (error instanceof z.ZodError) {
      const named = error.issues
        .map((i) => {
          const keys =
            i.code === "unrecognized_keys" ? ((i as { keys?: string[] }).keys ?? []) : [];
          const where = [...i.path.map(String), ...keys].join(".");
          return where === "" ? i.code : `${where}: ${i.code}`;
        })
        .join(", ");
      throw new SyntaxError(`skott.toml: invalid key (${named})`);
    }
    throw error;
  }
}

function parseTomlSubset(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let section: Record<string, unknown> = root;
  let sectionName = "";
  const seenSections = new Set<string>();
  const lines = text.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li] ?? "";
    const lineNo = li + 1;
    const trimmed = stripTomlComment(raw).trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("[")) {
      const m = /^\[([A-Za-z0-9_-]+)\]\s*$/.exec(trimmed);
      if (m === null) throw new SyntaxError(`skott.toml line ${lineNo}: malformed section header`);
      sectionName = m[1] ?? "";
      if (seenSections.has(sectionName) || sectionName in root) {
        throw new SyntaxError(`skott.toml line ${lineNo}: duplicate section [${sectionName}]`);
      }
      seenSections.add(sectionName);
      section = {};
      root[sectionName] = section;
      continue;
    }
    const km = /^([A-Za-z0-9_-]+)\s*=\s*/.exec(trimmed);
    if (km === null) {
      throw new SyntaxError(`skott.toml line ${lineNo}: expected "key = value"`);
    }
    const key = km[1] ?? "";
    if (key in section) {
      const where = sectionName === "" ? key : `${sectionName}.${key}`;
      throw new SyntaxError(`skott.toml line ${lineNo}: duplicate key "${where}"`);
    }
    // Values may span lines only as arrays; gather continuation lines
    // until the brackets balance (outside strings).
    let valueText = trimmed.slice(km[0].length);
    while (!tomlValueComplete(valueText) && li + 1 < lines.length) {
      li++;
      valueText += "\n" + stripTomlComment(lines[li] ?? "").trim();
    }
    if (!tomlValueComplete(valueText)) {
      throw new SyntaxError(`skott.toml line ${lineNo}: unterminated value for key "${key}"`);
    }
    section[key] = parseTomlValue(valueText, key, sectionName, lineNo);
  }
  return root;
}

/** Remove a trailing `#` comment that is not inside a quoted string. */
function stripTomlComment(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === '"') quote = "";
    } else if (quote === "'") {
      if (ch === "'") quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function tomlValueComplete(valueText: string): boolean {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < valueText.length; i++) {
    const ch = valueText[i] ?? "";
    if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === '"') quote = "";
    } else if (quote === "'") {
      if (ch === "'") quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "[") depth++;
    else if (ch === "]") depth--;
  }
  return depth <= 0 && quote === "";
}

function parseTomlValue(text: string, key: string, sectionName: string, lineNo: number): unknown {
  const where = sectionName === "" ? key : `${sectionName}.${key}`;
  const fail = (what: string): never => {
    throw new SyntaxError(`skott.toml line ${lineNo}: ${what} for key "${where}"`);
  };
  let pos = 0;
  const skipWs = (): void => {
    while (pos < text.length && /\s/.test(text[pos] ?? "")) pos++;
  };
  const parseValue = (): unknown => {
    skipWs();
    const ch = text[pos] ?? "";
    if (ch === '"') {
      pos++;
      let out = "";
      while (pos < text.length) {
        const c = text[pos++] ?? "";
        if (c === '"') return out;
        if (c === "\\") {
          const esc = text[pos++] ?? "";
          if (esc === "n") out += "\n";
          else if (esc === "t") out += "\t";
          else if (esc === "r") out += "\r";
          else if (esc === '"') out += '"';
          else if (esc === "\\") out += "\\";
          else if (esc === "u" || esc === "U") {
            const hex = text.slice(pos, pos + (esc === "u" ? 4 : 8));
            if (!/^[0-9a-fA-F]+$/.test(hex)) return fail("bad unicode escape");
            pos += hex.length;
            out += String.fromCodePoint(Number.parseInt(hex, 16));
          } else return fail("bad escape");
        } else out += c;
      }
      return fail("unterminated string");
    }
    if (ch === "'") {
      const end = text.indexOf("'", pos + 1);
      if (end === -1) return fail("unterminated string");
      const out = text.slice(pos + 1, end);
      pos = end + 1;
      return out;
    }
    if (ch === "[") {
      pos++;
      const items: unknown[] = [];
      skipWs();
      if (text[pos] === "]") {
        pos++;
        return items;
      }
      for (;;) {
        items.push(parseValue());
        skipWs();
        if (text[pos] === ",") {
          pos++;
          skipWs();
          if (text[pos] === "]") {
            pos++;
            return items;
          }
          continue;
        }
        if (text[pos] === "]") {
          pos++;
          return items;
        }
        return fail("expected ',' or ']' in array");
      }
    }
    const word = /^[A-Za-z0-9_+.-]+/.exec(text.slice(pos))?.[0] ?? "";
    if (word === "") return fail("unsupported value");
    pos += word.length;
    if (word === "true") return true;
    if (word === "false") return false;
    if (/^[+-]?\d[\d_]*$/.test(word)) {
      const n = Number(word.replace(/_/g, ""));
      if (!Number.isSafeInteger(n)) return fail("integer out of range");
      return n;
    }
    return fail(
      `unsupported value ${JSON.stringify(word)} (bare words, floats and inline tables are not in the skott.toml v1 subset)`,
    );
  };
  const value = parseValue();
  skipWs();
  if (pos < text.length) fail("trailing characters after value");
  return value;
}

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
  /**
   * Per-invocation remote Bazel output root (E03-S08 SPK6, additive
   * optional field at v1): an
   * absolute, metachar-free path the remote runner exports as
   * `SKOTT_OUTPUT_USER_ROOT` for this job only, instead of the host
   * wrapper's shared default. Absent = host default (unchanged).
   */
  outputRoot: z
    .string()
    .regex(/^[A-Za-z0-9._/-]+$/, "outputRoot must be a safe absolute path")
    .refine((v) => v.startsWith("/") && !v.split("/").includes(".."), {
      message: "outputRoot must be a safe absolute path",
    })
    .optional(),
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
  /** Escalation records only: estimated tokens (ceil(UTF-8 bytes/4)) for the payload. */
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
 * `--json` framing schemas (E02-S08 AC3; frozen v1 at E02-S11, snapshots in `snapshots/`). Every
 * `--json` stdout line is one JSON object: NDJSON *events* first
 * (`CliEventSchema` — a loose object discriminated by `event`, with
 * per-event payloads such as a `DiagnosticSchema` diagnostic under
 * `diagnostic`), then exactly ONE final {@link CliResultSchema}
 * object. Human/log lines never reach stdout under `--json`.
 */
export const CliEventSchema = z.looseObject({
  event: z.string().min(1),
});
export type CliEvent = z.infer<typeof CliEventSchema>;

export const CliResultSchema = z.looseObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  command: z.string().min(1),
  exit: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  ok: z.boolean(),
  meaning: z.string().min(1),
});
export type CliResult = z.infer<typeof CliResultSchema>;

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
  /** Sampling top_p in (0, 1]; transmitted on the wire when set, never recorded-only. */
  topP?: number;
  /**
   * Reasoning/thinking token budget (positive integer), or null for
   * provider-fixed reasoning. Transmitted when set; a provider that
   * cannot honour a token budget must refuse rather than drop it.
   */
  reasoningBudgetTokens?: number | null;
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
  /** top_p actually sent on this call, when the provider echoes it. */
  topP?: number;
  /** Reasoning token budget actually sent on this call, when echoed. */
  reasoningBudgetTokens?: number | null;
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

/**
 * Benchmark result/report schemas (E05-S03, AC4/AC5). Bench artifacts
 * version independently of the frozen v1 wire schemas above:
 * `BENCH_SCHEMA_VERSION` is bumped on ANY field add/change to
 * {@link BenchResultSchema} or {@link BenchReportSchema}, and the
 * golden snapshots in `test/bench-snapshot.json` pin both the JSON
 * Schemas and this version — adding a field without bumping the
 * version fails the snapshot test. E06 reads these schemas.
 */
export const BENCH_SCHEMA_VERSION = 2 as const;

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex chars");
const gitCommitHex = z.string().regex(/^[0-9a-f]{40}$/, "must be a full 40-hex commit id");

/** The four benchmark arms (PRD E05). */
export const BenchArmSchema = z.enum(["skott", "rt", "rattle-nomcp", "verus"]);
export type BenchArm = z.infer<typeof BenchArmSchema>;

/**
 * Pinned toolchain checksums (AC1/AC6), recorded in `bench/manifest.json`
 * and copied into every BenchResult. `releaseZipSha256` is the official
 * github.com/verus-lang/verus x86-linux release zip; `binarySha256` is
 * the extracted `verus` binary; `rustcSha256` is the rustc binary of the
 * toolchain the pinned Verus release requires (version.json /
 * rust-toolchain.toml), and `rustcVersionOutputSha256` is the SHA-256 of
 * that rustc's `rustc -vV` output text.
 */
export const ToolchainPinsSchema = z.strictObject({
  verus: z.strictObject({
    version: z.string().min(1),
    releaseZipSha256: sha256Hex,
    binarySha256: sha256Hex,
  }),
  rust: z.strictObject({
    toolchain: z.string().min(1),
    rustcSha256: sha256Hex,
    rustcVersionOutputSha256: sha256Hex,
  }),
  z3: z.strictObject({
    version: z.string().min(1),
    sha256: sha256Hex,
  }),
});
export type ToolchainPins = z.infer<typeof ToolchainPinsSchema>;

/** Token buckets of the pre-registered metric (E05-S02 AC7): total = the five buckets summed. */
const benchTokenBucketsShape = {
  inputUncachedTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
  cacheReadTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  reasoningTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
};
/** Unrefined buckets for per-bucket medians (medians of parts need not sum to the median total). */
export const BenchMedianTokenBucketsSchema = z.strictObject(benchTokenBucketsShape);
export type BenchMedianTokenBuckets = z.infer<typeof BenchMedianTokenBucketsSchema>;
export const BenchTokenBucketsSchema = z
  .strictObject(benchTokenBucketsShape)
  .superRefine((b, ctx) => {
    const sum =
      b.inputUncachedTokens +
      b.cacheWriteTokens +
      b.cacheReadTokens +
      b.outputTokens +
      b.reasoningTokens;
    if (sum !== b.totalTokens) {
      ctx.addIssue({
        code: "custom",
        message: `totalTokens (${b.totalTokens}) must equal the bucket sum (${sum})`,
      });
    }
  });
export type BenchTokenBuckets = z.infer<typeof BenchTokenBucketsSchema>;

/** Wall time is reported as exactly two fields (E05-S02 AC7): LLM wait plus tool time. */
export const BenchWallTimeSchema = z.strictObject({
  llmWaitMs: z.number().int().min(0),
  toolTimeMs: z.number().int().min(0),
});
export type BenchWallTime = z.infer<typeof BenchWallTimeSchema>;

/** Host load sampled when a run starts (AC3). `thresholdLoad1m` is the recorded quiet-host threshold. */
export const HostLoadSchema = z.strictObject({
  loadAverage1m: z.number().min(0),
  loadAverage5m: z.number().min(0),
  loadAverage15m: z.number().min(0),
  thresholdLoad1m: z.number().positive(),
});
export type HostLoad = z.infer<typeof HostLoadSchema>;

/**
 * Which timing numbers are comparable (AC3): \`wall\` only when the run
 * host load at start was at or below the recorded threshold; otherwise
 * the result falls back to CPU-seconds beside wall time.
 */
export const BenchTimingBasisSchema = z.enum(["wall", "cpu-seconds"]);
export type BenchTimingBasis = z.infer<typeof BenchTimingBasisSchema>;

export const BenchRunStatusSchema = z.enum(["succeeded", "failed", "capped"]);
export type BenchRunStatus = z.infer<typeof BenchRunStatusSchema>;

/**
 * One recorded benchmark cell run (AC4: runHost, buildHost, toolchain
 * versions, harnessCommit, skottVersion, compilerRev, grammarTag are
 * required). AC3 consistency is enforced: `timingBasis: "cpu-seconds"`
 * requires `hostLoad` above the threshold AND `cpuSeconds`; `wall`
 * basis forbids a recorded load above the threshold.
 */
export const BenchResultSchema = z
  .strictObject({
    schemaVersion: z.literal(BENCH_SCHEMA_VERSION),
    resultId: z.string().min(1),
    taskId: z.string().min(1),
    arm: BenchArmSchema,
    modelSnapshotId: z.string().min(1),
    /** Independent repetition index (providers have no sampling seed). */
    seed: z.number().int().min(0),
    status: BenchRunStatusSchema,
    success: z.boolean(),
    /** Failure reasons; empty exactly when the run succeeded. */
    failureReasons: z.array(z.string().min(1)),
    startedAt: z.string().min(1),
    endedAt: z.string().min(1),
    wall: BenchWallTimeSchema,
    cpuSeconds: z.number().min(0).optional(),
    /** Required on EVERY result (AC3): a wall-basis claim is only comparable when the load at start was measured at or below threshold, so omitting the evidence must not parse. */
    hostLoad: HostLoadSchema,
    timingBasis: BenchTimingBasisSchema,
    tokens: BenchTokenBucketsSchema,
    runHost: z.string().min(1),
    buildHost: z.string().min(1),
    toolchain: ToolchainPinsSchema,
    harnessCommit: gitCommitHex,
    skottVersion: z.string().min(1),
    compilerRev: gitCommitHex,
    grammarTag: z.string().min(1),
  })
  .superRefine((r, ctx) => {
    if (r.success !== (r.status === "succeeded")) {
      ctx.addIssue({
        code: "custom",
        path: ["success"],
        message: "success must be true exactly when status is succeeded",
      });
    }
    if (r.success && r.failureReasons.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["failureReasons"],
        message: "a succeeded run carries no failure reasons",
      });
    }
    if (!r.success && r.failureReasons.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["failureReasons"],
        message: "a failed/capped run must list its failure reasons",
      });
    }
    const above = r.hostLoad.loadAverage1m > r.hostLoad.thresholdLoad1m;
    if (r.timingBasis === "cpu-seconds") {
      if (!above)
        ctx.addIssue({
          code: "custom",
          path: ["hostLoad"],
          message: "cpu-seconds basis requires loadAverage1m above thresholdLoad1m",
        });
      if (r.cpuSeconds === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["cpuSeconds"],
          message: "cpu-seconds basis requires cpuSeconds beside wall time",
        });
    } else if (above) {
      ctx.addIssue({
        code: "custom",
        path: ["timingBasis"],
        message:
          "wall basis forbids a loadAverage1m above the recorded threshold; use cpu-seconds basis",
      });
    }
  });
export type BenchResult = z.infer<typeof BenchResultSchema>;

/** One failed cell run in a BenchReport, with its reasons (AC5). */
export const BenchFailureSchema = z.strictObject({
  resultId: z.string().min(1),
  taskId: z.string().min(1),
  arm: BenchArmSchema,
  modelSnapshotId: z.string().min(1),
  seed: z.number().int().min(0),
  status: z.enum(["failed", "capped"]),
  reasons: z.array(z.string().min(1)).min(1),
});
export type BenchFailure = z.infer<typeof BenchFailureSchema>;

/**
 * Per-cell aggregate over seeds (AC5): median/min/max of total tokens,
 * median wall split, success count. Median bucket fields are medians
 * of each bucket (kept unrefined: medians of parts need not sum to the
 * median of the total).
 */
export const BenchCellSchema = z.strictObject({
  taskId: z.string().min(1),
  arm: BenchArmSchema,
  modelSnapshotId: z.string().min(1),
  seeds: z.number().int().min(1),
  successCount: z.number().int().min(0),
  medianTotalTokens: z.number().int().min(0),
  minTotalTokens: z.number().int().min(0),
  maxTotalTokens: z.number().int().min(0),
  medianTokens: BenchMedianTokenBucketsSchema,
  medianWall: BenchWallTimeSchema,
  /** Median CPU-seconds over the cell's seeds, beside medianWall, so cpu-seconds/mixed reports can report CPU per cell (AC3/AC5). Required by the BenchReport refine whenever timingComparability is not "wall". */
  medianCpuSeconds: z.number().min(0).optional(),
});
export type BenchCell = z.infer<typeof BenchCellSchema>;

/**
 * The shape of `bench/results.json` (AC5): per-cell median/min-max,
 * failures with reasons, host(s), pins, token buckets and wall time.
 * `timingComparability` states which numbers a reader may compare:
 * wall numbers only under `wall`; under `cpu-seconds`/`mixed` wall
 * medians must be read beside CPU-seconds (AC3).
 */
export const BenchReportSchema = z
  .strictObject({
    schemaVersion: z.literal(BENCH_SCHEMA_VERSION),
    tag: z.string().min(1),
    generatedAt: z.string().min(1),
    runHost: z.string().min(1),
    buildHost: z.string().min(1),
    toolchain: ToolchainPinsSchema,
    timingComparability: z.enum(["wall", "cpu-seconds", "mixed"]),
    cells: z.array(BenchCellSchema),
    failures: z.array(BenchFailureSchema),
  })
  .superRefine((r, ctx) => {
    r.cells.forEach((c, i) => {
      if (r.timingComparability !== "wall" && c.medianCpuSeconds === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["cells", i, "medianCpuSeconds"],
          message: "cpu-seconds/mixed comparability requires medianCpuSeconds per cell",
        });
      if (c.successCount > c.seeds)
        ctx.addIssue({
          code: "custom",
          path: ["cells", i, "successCount"],
          message: "successCount exceeds seeds",
        });
      if (!(c.minTotalTokens <= c.medianTotalTokens && c.medianTotalTokens <= c.maxTotalTokens)) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", i],
          message: "min <= median <= max total tokens required",
        });
      }
    });
  });
export type BenchReport = z.infer<typeof BenchReportSchema>;

/** JSON Schemas for the bench artifacts, snapshot-pinned in `test/bench-snapshot.json`. */
export function benchResultJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(BenchResultSchema) as Record<string, unknown>;
}
export function benchReportJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(BenchReportSchema) as Record<string, unknown>;
}

/**
 * Read-tier MCP tools (E03-S06; the five schemas below are marked for
 * the E03-S08 freeze together with the other four tools). The pure
 * implementations live in `@skott-lang/mcp` (`src/read-tools.ts`);
 * the AnTT index builder lives in `@skott-lang/compiler-adapter`
 * (`src/antt-index.ts`).
 */
export const READ_TOOL_PROVISIONAL = true as const;

/** The 9 shipped tool names (architecture-base frozen set). */
export const SKOTT_TOOL_NAMES = [
  "skott_check",
  "skott_build",
  "skott_get_job",
  "skott_lookup_contract",
  "skott_lookup_lemma",
  "skott_pending_proofs",
  "skott_translate",
  "skott_audit_proof",
  "skott_explain_syntax",
] as const;
export type SkottToolName = (typeof SKOTT_TOOL_NAMES)[number];

/**
 * Tool descriptions (E03-S06 AC6): all 9 together are at most 2400
 * UTF-8 bytes (proxy `ceil(bytes/4)` <= 600 tokens; descriptions
 * count in the benchmark). Keep them short; a test enforces the cap.
 */
export const TOOL_DESCRIPTIONS: Readonly<Record<SkottToolName, string>> = {
  skott_check:
    "Type-check .skott sources with the pinned compiler (sandboxed); mode unproved|proved, wait=false returns a jobId.",
  skott_build:
    "Build checked sources into artifacts (sandboxed); returns a jobId or finished artifacts plus diagnostics.",
  skott_get_job:
    "Read a job by id: state and progress entries after sinceSeq, filterable by severity and limit.",
  skott_lookup_contract:
    "Find project functions by symbol or query; returns name, signature, requires and ensures clauses.",
  skott_lookup_lemma:
    "Search the AnTT library index (BM25) for lemmas; returns name, statement, library and file.",
  skott_pending_proofs:
    "List unproved functions from the latest proved job plus source markers; never compiles.",
  skott_translate:
    "Translate a TypeScript-subset file to the Rust dialect; lists unsupported constructs.",
  skott_audit_proof:
    "Audit sources for assume, axioms, proved=False, weakened contracts and trusted boundaries.",
  skott_explain_syntax:
    "Explain a grammar topic from the generated grammar-coverage table, with examples.",
};

/** Proxy token count for tool descriptions (AC6): `ceil(UTF-8 bytes / 4)`, no tokenizer library. */
export function toolDescriptionProxyTokens(): number {
  const bytes = new TextEncoder().encode(Object.values(TOOL_DESCRIPTIONS).join("\n")).length;
  return Math.ceil(bytes / 4);
}

/** `skott_lookup_lemma {query, limit?}` (AC1). */
export const LookupLemmaInputSchema = z.strictObject({
  query: z.string().min(1),
  limit: z.number().int().min(1).max(100).optional(),
});
export type LookupLemmaInput = z.infer<typeof LookupLemmaInputSchema>;

export const LemmaHitSchema = z.strictObject({
  name: z.string().min(1),
  statement: z.string(),
  library: z.string().min(1),
  file: z.string().min(1),
  source: z.literal("bm25"),
});
export type LemmaHit = z.infer<typeof LemmaHitSchema>;

export const LookupLemmaOutputSchema = z.strictObject({
  items: z.array(LemmaHitSchema),
});
export type LookupLemmaOutput = z.infer<typeof LookupLemmaOutputSchema>;

/** `skott_lookup_contract {symbol|query, limit?}` (AC2): exactly one of symbol/query. */
export const LookupContractInputSchema = z
  .strictObject({
    symbol: z.string().min(1).optional(),
    query: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .refine((v) => (v.symbol === undefined) !== (v.query === undefined), {
    message: "exactly one of symbol or query is required",
  });
export type LookupContractInput = z.infer<typeof LookupContractInputSchema>;

export const ContractHitSchema = z.strictObject({
  name: z.string().min(1),
  signature: z.string().min(1),
  requires: z.array(z.string()),
  ensures: z.array(z.string()),
  file: z.string().min(1),
});
export type ContractHit = z.infer<typeof ContractHitSchema>;

export const LookupContractOutputSchema = z.strictObject({
  items: z.array(ContractHitSchema),
});
export type LookupContractOutput = z.infer<typeof LookupContractOutputSchema>;

/** `skott_pending_proofs {paths?}` (AC3). Never compiles. */
export const PendingProofsInputSchema = z.strictObject({
  paths: z.array(z.string().min(1)).optional(),
});
export type PendingProofsInput = z.infer<typeof PendingProofsInputSchema>;

export const PendingProofItemSchema = z.strictObject({
  fn: z.string().min(1),
  file: z.string().min(1),
  span: SpanSchema,
  state: z.literal("pending"),
  reason: z.string().min(1),
});
export type PendingProofItem = z.infer<typeof PendingProofItemSchema>;

export const PendingProofsOutputSchema = z.strictObject({
  items: z.array(PendingProofItemSchema),
  counts: z.record(z.string(), z.number().int().min(0)),
  state: z.enum(["empty", "unknown", "pending"]).optional(),
  hint: z.string().optional(),
});
export type PendingProofsOutput = z.infer<typeof PendingProofsOutputSchema>;

/** `skott_audit_proof {paths?, baseline?}` (AC4). */
export const AuditProofInputSchema = z.strictObject({
  paths: z.array(z.string().min(1)).optional(),
  baseline: z.string().min(1).optional(),
});
export type AuditProofInput = z.infer<typeof AuditProofInputSchema>;

export const AuditFindingKindSchema = z.enum([
  "assume",
  "axiom",
  "proved=false",
  "weakened-contract",
  "trusted-boundary",
]);
export type AuditFindingKind = z.infer<typeof AuditFindingKindSchema>;

export const AuditFindingSchema = z.strictObject({
  kind: AuditFindingKindSchema,
  file: z.string().min(1),
  span: SpanSchema,
});
export type AuditFinding = z.infer<typeof AuditFindingSchema>;

export const AuditProofOutputSchema = z.strictObject({
  findings: z.array(AuditFindingSchema),
  clean: z.boolean(),
  /** Kinds that could not be checked (no baseline): never silently clean. */
  unchecked: z.array(AuditFindingKindSchema),
});
export type AuditProofOutput = z.infer<typeof AuditProofOutputSchema>;

/**
 * `BakedProof` (E06-S03): the stamped record `skott bake` writes to
 * `proofs/<id>.json` for one site sample. Frozen with schemaVersion 1
 * and a JSON Schema snapshot under `snapshots/` (E02-S11 mechanism).
 * A tick is green only when `status` is "proved"; the site stamp gate
 * recomputes `sourceSha256` over the normalised sample text and
 * compares every stamp field against `skott.toml` + the workspace
 * version before it lets a production build render ticks.
 */
export const BakedProofStampSchema = z.strictObject({
  compilerRev: z.string().regex(/^[0-9a-f]{40}$/, "compilerRev must be a 40-hex commit"),
  compilerSha256: sha256HexSchema,
  skottVersion: z.string().min(1),
  edition: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  hostKernel: z.string().min(1),
});
export type BakedProofStamp = z.infer<typeof BakedProofStampSchema>;

export const BakedProofTickSchema = z.strictObject({
  id: z.string().min(1),
  kind: ContractLinkKindSchema,
  /** 1-based source line of the contract clause. */
  line: z.number().int().min(1),
  /** Trimmed source text of the contract line. */
  statement: z.string().min(1),
  status: z.enum(["proved", "failed"]),
});
export type BakedProofTick = z.infer<typeof BakedProofTickSchema>;

export const BakedProofSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** Sample id: `proofs/<id>.json` + `proofs/<id>.rt` file stem. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "id must be kebab-case"),
  /** Project-relative origin: a `.skott` path or a content fence (`path#bake=<id>`). */
  source: z.string().min(1),
  /** SHA-256 of the normalised sample text (see `normaliseSampleText`). */
  sourceSha256: sha256HexSchema,
  /** SHA-256 of the generated `.rt` text. */
  generatedSha256: sha256HexSchema,
  /** Repo-relative path of the generated `.rt` companion file. */
  generatedPath: z.string().min(1),
  /** The proved check that ran: exit code and diagnostics (relativised). */
  check: z.strictObject({
    mode: z.literal("proved"),
    exit: z.number().int(),
  }),
  diagnostics: z.array(DiagnosticSchema),
  /** `skott_audit_proof` findings for the sample (relativised files). */
  audit: z.strictObject({
    clean: z.boolean(),
    findings: z.array(AuditFindingSchema),
  }),
  ticks: z.array(BakedProofTickSchema),
  stamp: BakedProofStampSchema,
});
export type BakedProof = z.infer<typeof BakedProofSchema>;
export const BakedProof = BakedProofSchema;

/**
 * Normalised sample text for `sourceSha256`: CRLF/CR -> LF, trailing
 * whitespace trimmed per line, trailing blank lines dropped, exactly
 * one trailing newline (empty text normalises to ""). Shared by
 * `skott bake` and the site stamp gate so both hash identically.
 */
export function normaliseSampleText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** One `skott bake=<id>` fence found in a markdown document. */
export interface BakeFence {
  id: string;
  /** Fence body (the sample `.skott` text), LF-normalised by the reader. */
  text: string;
}

/**
 * Extract every fenced block whose info string is `skott` with a
 * `bake=<id>` meta token. Shared by `skott bake` (enumeration) and
 * the site stamp gate so both see the same fence set. A fence with a
 * malformed bake id (empty or non-kebab) is reported with that raw
 * id so callers fail naming it instead of silently skipping it.
 */
export function parseBakeFences(markdown: string): BakeFence[] {
  const out: BakeFence[] = [];
  const fenceRe = /^```skott\b([^\n]*)\n([\s\S]*?)^```/gm;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(markdown)) !== null) {
    const meta = m[1] ?? "";
    const idMatch = /\bbake=([^\s"]+)/.exec(meta);
    if (idMatch === null) continue;
    out.push({ id: idMatch[1] ?? "", text: m[2] ?? "" });
  }
  return out;
}

/**
 * MCP handshake (E03-S07 AC1): the `initialize` result carries these
 * fields at top level (plus `protocolVersion`/`serverInfo` per the MCP
 * spec). `capabilities` is the standard MCP server-capabilities object.
 */
export const McpHandshakeSchema = z.strictObject({
  skottVersion: z.string().min(1),
  schemaVersion: z.literal(SCHEMA_VERSION),
  compilerRev: z.string().min(1),
  edition: z.string().min(1),
  capabilities: z.record(z.string(), z.unknown()),
});
export type McpHandshake = z.infer<typeof McpHandshakeSchema>;

/** `skott_check {paths?, mode?, wait?}` (E03-S07): `wait:false` returns `{jobId, progress}` for a detached job (E03-S04). */
export const CheckModeSchema = z.enum(["unproved", "proved", "both"]);
export type CheckMode = z.infer<typeof CheckModeSchema>;

export const CheckInputSchema = z.strictObject({
  paths: z.array(z.string().min(1)).optional(),
  mode: CheckModeSchema.optional(),
  wait: z.boolean().optional(),
});
export type CheckInput = z.infer<typeof CheckInputSchema>;

/** One compiler column of a check row, as reported to MCP clients. */
export const CheckColumnOutputSchema = z.strictObject({
  ok: z.boolean(),
  exitCode: z.number().int().nullable(),
  diagnostics: z.array(DiagnosticSchema),
});
export type CheckColumnOutput = z.infer<typeof CheckColumnOutputSchema>;

export const CheckRowOutputSchema = z.strictObject({
  source: z.string().min(1),
  verdict: z.enum(["accepted", "rejected"]),
  unproved: CheckColumnOutputSchema.optional(),
  proved: CheckColumnOutputSchema.optional(),
});
export type CheckRowOutput = z.infer<typeof CheckRowOutputSchema>;

/**
 * `skott_check` output (E03-S07 AC3/AC4): `diagnostics` are flattened
 * `Diagnostic[]` in `.skott` coordinates (original `.rt` span/raw kept
 * per diagnostic); `state: "empty"` mirrors the CLI no-sources state;
 * a detached (`wait:false`) run returns `jobId` + `progress`.
 */
export const CheckOutputSchema = z.strictObject({
  diagnostics: z.array(DiagnosticSchema),
  artifacts: z.array(z.string()),
  accepted: z.boolean().optional(),
  exit: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  rows: z.array(CheckRowOutputSchema).optional(),
  jobId: z.string().min(1).optional(),
  progress: JobProgressSchema.optional(),
  state: z.enum(["empty"]).optional(),
});
export type CheckOutput = z.infer<typeof CheckOutputSchema>;

/** `skott_build {paths?, mode?, wait?}` (E03-S07): builds checked sources; `artifacts` are bazel targets. */
export const BuildInputSchema = z.strictObject({
  paths: z.array(z.string().min(1)).optional(),
  mode: CheckModeSchema.optional(),
  wait: z.boolean().optional(),
});
export type BuildInput = z.infer<typeof BuildInputSchema>;

export const BuildOutputSchema = z.strictObject({
  diagnostics: z.array(DiagnosticSchema),
  artifacts: z.array(z.string()),
  ok: z.boolean(),
  exit: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  targets: z.array(z.string()).optional(),
  jobId: z.string().min(1).optional(),
  progress: JobProgressSchema.optional(),
  state: z.enum(["empty"]).optional(),
});
export type BuildOutput = z.infer<typeof BuildOutputSchema>;

/** `skott_explain_syntax {topic}` (AC5): generated from docs/grammar-coverage.md. */
export const ExplainSyntaxInputSchema = z.strictObject({
  topic: z.string().min(1),
});
export type ExplainSyntaxInput = z.infer<typeof ExplainSyntaxInputSchema>;

export const ExplainSyntaxOutputSchema = z.strictObject({
  text: z.string().min(1),
  examples: z.array(z.string()),
});
export type ExplainSyntaxOutput = z.infer<typeof ExplainSyntaxOutputSchema>;

/**
 * `skott_translate` (E03-S08 freeze; tool unlisted until E08).
 * Input `{file, from: "ts"}` per architecture-base MCP table;
 * output `{rs, unsupported[], diagnostics[]}` where each
 * unsupported entry is an {@link UnsupportedConstruct} (AC5:
 * `{file, line, col, endLine, endCol, construct, reason, code}`,
 * 1-based lines/cols, carried inside the translate snapshot).
 */
export const UnsupportedConstructSchema = z.strictObject({
  file: z.string().min(1),
  line: z.number().int().min(1),
  col: z.number().int().min(1),
  endLine: z.number().int().min(1),
  endCol: z.number().int().min(1),
  construct: z.string().min(1),
  reason: z.string(),
  code: z.string().min(1),
});
export type UnsupportedConstruct = z.infer<typeof UnsupportedConstructSchema>;

export const TranslateInputSchema = z.strictObject({
  file: z.string().min(1),
  from: z.literal("ts"),
});
export type TranslateInput = z.infer<typeof TranslateInputSchema>;

export const TranslateOutputSchema = z.strictObject({
  rs: z.string(),
  unsupported: z.array(UnsupportedConstructSchema),
  diagnostics: z.array(DiagnosticSchema),
});
export type TranslateOutput = z.infer<typeof TranslateOutputSchema>;

/**
 * Frozen input/output schema pair per tool (E03-S08 AC5). The
 * snapshots under `snapshots/tools/<name>.json` are generated from
 * this registry (and, for the 8 listed tools, verified against the
 * live server `tools/list` output in the mcp package tests).
 * `skott_translate` is frozen here but stays unlisted until E08.
 */
export interface ToolSchemaEntry {
  input: z.ZodType;
  output: z.ZodType;
}

export const TOOL_SCHEMAS: Readonly<Record<SkottToolName, ToolSchemaEntry>> = {
  skott_check: { input: CheckInputSchema, output: CheckOutputSchema },
  skott_build: { input: BuildInputSchema, output: BuildOutputSchema },
  skott_get_job: { input: GetJobInputSchema, output: JobViewSchema },
  skott_lookup_contract: {
    input: LookupContractInputSchema,
    output: LookupContractOutputSchema,
  },
  skott_lookup_lemma: { input: LookupLemmaInputSchema, output: LookupLemmaOutputSchema },
  skott_pending_proofs: {
    input: PendingProofsInputSchema,
    output: PendingProofsOutputSchema,
  },
  skott_translate: { input: TranslateInputSchema, output: TranslateOutputSchema },
  skott_audit_proof: { input: AuditProofInputSchema, output: AuditProofOutputSchema },
  skott_explain_syntax: {
    input: ExplainSyntaxInputSchema,
    output: ExplainSyntaxOutputSchema,
  },
};

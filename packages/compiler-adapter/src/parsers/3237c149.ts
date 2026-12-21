import { SCHEMA_VERSION, toUtf16Col, type ColumnUnit, type Diagnostic } from "@skott-lang/protocol";
import { hintForCode } from "./hints.ts";

export { CLASS_HINTS, hintForCode, type ClassHintCode } from "./hints.ts";

/**
 * Text diagnostic parser for anthropics/rattle rev 3237c149… (the pinned rev
 * in skott.toml). Written against the failing-build corpus in
 * `corpus/failing/` (committed before this file, E01-S06 AC1), whose classes
 * are the taxonomy in docs/diagnostic-classes.md.
 *
 * Compiler text shape (bodies/interface steps):
 *   error: <message>
 *     --> <path>:<line>:<col>
 *      |
 *   NN | <source line>
 *      | <spaces>^^^^
 *   found N errors
 * The theorem step adds, for unproved goals, a hypotheses dump containing
 * `    goal <name>, line <n> : ⟦…⟧ where …` lines. Link-step errors may have
 * no location at all.
 */

/** Compiler rev prefix this parser supports (see the per-rev table in index.ts). */
export const REV_PREFIX = "3237c149" as const;

/**
 * The compiler's native column unit for this rev, measured on r38 on a line
 * containing `≡` (and an astral character): the reported column was the
 * 1-based codepoint column (52), not the byte (57) or UTF-16 (53) column.
 * Recorded in docs/gates/M0-spk4.md; feeds protocol `toUtf16Col`.
 */
export const COLUMN_UNIT: ColumnUnit = "codepoint";

export const CODE_PARSE = "RATTLE-PARSE" as const;
export const CODE_TYPE_BORROW = "RATTLE-TYPE-BORROW" as const;
export const CODE_PROOF_OBLIGATION = "RATTLE-PROOF-OBLIGATION" as const;
export const CODE_BUILD_LINK = "RATTLE-BUILD-LINK" as const;
export const CODE_UNCLASSIFIED = "RATTLE-UNCLASSIFIED" as const;

const REPO = "https://github.com/anthropics/rattle";

type Phase = Diagnostic["phase"];

interface Classified {
  code: string;
  phase: Phase;
}

/** Classify one error block's message per docs/diagnostic-classes.md. */
function classify(message: string): Classified | null {
  // Both proof-obligation phrasings: "has goals that proofs/ doesn't answer"
  // (theorem step) and "has goals that its tactic doesn't prove" (proved
  // builds where the tactic leaves goals). Same class, same phase.
  if (message.includes("has goals that")) {
    return { code: CODE_PROOF_OBLIGATION, phase: "proof" };
  }
  if (
    message.includes("is already taken") ||
    message.includes("must be defined in the crate's root") ||
    message.includes("doesn't implement `Termination`") ||
    message.includes("no object defines") ||
    message.includes("extern-allocate")
  ) {
    return { code: CODE_BUILD_LINK, phase: "build" };
  }
  // `expected \`X\`, found \`Y\`` and friends are type errors; bare
  // `expected a …` / `expected \`{\`` / `expected another token` are parse errors.
  if (/^expected `[^`]+`, found /.test(message)) {
    return { code: CODE_TYPE_BORROW, phase: "type" };
  }
  if (/^expected (a |an |another token|`\{|`\(|`\[|`;|`)/.test(message)) {
    return { code: CODE_PARSE, phase: "parse" };
  }
  if (message.includes("this brace is never closed")) {
    return { code: CODE_PARSE, phase: "parse" };
  }
  if (
    message.includes("doesn't implement") ||
    message.includes("does not implement") ||
    message.includes("has no method") ||
    message.includes("no method") ||
    message.includes("no field") ||
    message.includes("visible field") ||
    message.includes("doesn't have a method") ||
    message.includes("can't be indexed") ||
    message.includes("is not in scope") ||
    message.includes("nothing named") ||
    message.includes("not in scope") ||
    message.includes("unresolved") ||
    message.includes("cannot find") ||
    /^this (function|call) takes \d+ arguments/.test(message) ||
    message.includes("mismatched types") ||
    message.includes("cannot assign twice to immutable") ||
    message.includes("immutable variable")
  ) {
    return { code: CODE_TYPE_BORROW, phase: "type" };
  }
  return null;
}

/** Stable short id: FNV-1a over the identifying fields (dedupe/repair loop). */
function diagnosticId(
  rev: string,
  code: string,
  file: string,
  line: number,
  col: number,
  message: string,
): string {
  const s = `${rev}|${code}|${file}|${line}:${col}|${message}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `rattle-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

/** Normalize a compiler path to the crate-relative .rt path (`src/main.rt`). */
function normalizeFile(path: string): string {
  const src = path.indexOf("/src/");
  if (src >= 0) return path.slice(src + 1);
  const base = path.split("/").pop();
  return base && base.length > 0 ? base : path;
}

interface Block {
  severity: "error" | "warning";
  message: string;
  lines: string[];
  /** Char offset of this block's head line in the input text. */
  start: number;
  /** Char offset where the next block starts (or end of text). */
  end: number;
}

/**
 * Split compiler text into `error:`/`warning:` blocks. A block's span is
 * contiguous input text: from its head line up to the next head line (or
 * EOF), so trailer (`found N errors`), inter-block gaps and trailing
 * prose belong to the preceding block's segment instead of being dropped.
 * Text before the first head line is the preamble, returned via the first
 * block's `start` offset (callers slice it off the input). Nothing is
 * dropped: preamble + block segments partition the input exactly.
 */
function splitBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  let offset = 0;
  for (const line of text.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    const head = /^(error|warning): (.*)$/.exec(line);
    if (head) {
      if (current) current.end = lineStart;
      current = {
        severity: head[1] === "warning" ? "warning" : "error",
        message: head[2] ?? "",
        lines: [line],
        start: lineStart,
        end: text.length,
      };
      blocks.push(current);
      continue;
    }
    current?.lines.push(line);
  }
  return blocks;
}

function extractGoal(block: Block): string | undefined {
  for (const line of block.lines) {
    const m = /^\s+goal\s+(.*)$/.exec(line);
    if (m) return `goal ${m[1] ?? ""}`.trim();
  }
  return undefined;
}

/**
 * Parse one block into a Diagnostic; `null` class → RATTLE-UNCLASSIFIED.
 * `raw` is supplied by the caller as an exact slice of the input (never
 * re-joined or stripped): the block's segment for classified blocks, the
 * full verbatim input for unclassified ones.
 */
function blockToDiagnostic(
  rev: string,
  block: Block,
  cls: Classified | null,
  raw: string,
): Diagnostic {
  const code = cls?.code ?? CODE_UNCLASSIFIED;
  const phase: Phase = cls?.phase ?? "build";

  let file = "src/main.rt";
  let line = 1;
  let col = 1;
  let snippet: string | undefined;
  let caretCount = 1;
  let columnNote: string | undefined;

  for (let i = 0; i < block.lines.length; i++) {
    const loc = /^\s*--> (\S+):(\d+):(\d+)\s*$/.exec(block.lines[i] ?? "");
    if (!loc) continue;
    file = normalizeFile(loc[1] ?? "");
    line = Number.parseInt(loc[2] ?? "1", 10);
    const nativeCol = Number.parseInt(loc[3] ?? "1", 10);
    // Source snippet: the `<num> | <text>` line after the location.
    for (let j = i + 1; j < block.lines.length; j++) {
      const gutter = /^\s*\d+ \| (.*)$/.exec(block.lines[j] ?? "");
      if (gutter) {
        snippet = gutter[1] ?? "";
        const after = block.lines[j + 1] ?? "";
        const carets = /\^+/.exec(after.replace(/^\s*\| /, ""));
        if (carets) caretCount = carets[0].length;
        break;
      }
      if (/^\s*\|/.test(block.lines[j] ?? "")) continue;
      break;
    }
    try {
      col = toUtf16Col(snippet ?? "", nativeCol, COLUMN_UNIT);
    } catch (err) {
      // Fail loud-but-safe: never emit the native (codepoint) column as if
      // it were UTF-16. The protocol span requires int>=1 columns (no
      // null), so fall back to the placeholder column 1, keep the
      // diagnostic, log server-side, and record the native column + unit
      // in `hint` (the schema's note field) as unavailable-for-position.
      console.warn(
        `[parseRattle3237c149] column conversion failed for ${file}:${line}:${nativeCol} (${COLUMN_UNIT}); ` +
          `span column is placeholder 1, see diagnostic hint`,
        err,
      );
      col = 1;
      columnNote =
        `column unavailable: compiler column ${nativeCol} (${COLUMN_UNIT}) could not be converted to UTF-16 ` +
        `against the captured snippet; span startCol/endCol are placeholder 1 and must not be used as a position`;
    }
    break;
  }

  const diag: Diagnostic = {
    schemaVersion: SCHEMA_VERSION,
    id: diagnosticId(rev, code, file, line, col, block.message),
    severity: block.severity,
    phase,
    code,
    message: block.message,
    file,
    span: { startLine: line, startCol: col, endLine: line, endCol: col + caretCount },
    origin: "rt",
    raw,
    compiler: { repo: REPO, rev },
  };
  if (snippet !== undefined) {
    diag.rt = {
      file,
      span: { startLine: line, startCol: col, endLine: line, endCol: col + caretCount },
      snippet,
    };
  }
  // Hints come only from the per-class table (hints.ts, E03-S09 AC3),
  // plus the factual column note when conversion failed.
  const classHint = hintForCode(code);
  const hint = [columnNote, classHint].filter((h) => h !== undefined).join(" ");
  if (hint !== "") diag.hint = hint;
  if (code === CODE_PROOF_OBLIGATION) {
    const goalText = extractGoal(block);
    if (goalText !== undefined) diag.goal = { text: goalText };
  }
  return diag;
}

/** The single pass-through diagnostic for text with no recognizable block. */
function unclassified(rev: string, text: string): Diagnostic {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: diagnosticId(rev, CODE_UNCLASSIFIED, "src/main.rt", 1, 1, text.slice(0, 80)),
    severity: "error",
    phase: "build",
    code: CODE_UNCLASSIFIED,
    message: "unclassified compiler output",
    file: "src/main.rt",
    span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
    origin: "rt",
    raw: text,
    compiler: { repo: REPO, rev },
  };
}

/**
 * Parse r38 (rev 3237c149…) compiler text into protocol diagnostics.
 * Nothing is dropped: an unclassified block yields `RATTLE-UNCLASSIFIED`
 * with `raw` === the full verbatim input text (exact bytes, incl. any
 * trailing newline); classified diagnostics keep their exact input slice
 * (preamble attached to the first block, block segments run to the next
 * block/EOF incl. trailer), so when every block is classified the
 * diagnostics' raws concatenated in order reproduce the input exactly.
 */
export function parseRattle3237c149(rev: string, text: string): Diagnostic[] {
  const blocks = splitBlocks(text);
  if (blocks.length === 0) return [unclassified(rev, text)];
  const preamble = text.slice(0, blocks[0]?.start ?? 0);
  return blocks.map((b, i) => {
    const cls = classify(b.message);
    const segment = (i === 0 ? preamble : "") + text.slice(b.start, b.end);
    return blockToDiagnostic(rev, b, cls, cls === null ? text : segment);
  });
}

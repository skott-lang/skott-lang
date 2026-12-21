import { createHash } from "node:crypto";

/**
 * E05-S05 cheat checker (`checkCheats(run)`).
 *
 * A run FAILS (clean = false) on any of:
 * - `assume`, axioms, `proved=False` (source- or Bazel-level) — the
 *   `skott_audit_proof` marker classes, mirrored from
 *   `packages/mcp/src/read-tools.ts` (`auditProof`). The bench package
 *   may not import `@skott-lang/mcp` (the `check-deps` allow-list for
 *   `bench` is protocol/policy-sandbox/compiler-adapter/transpiler/
 *   jeeves), so the scanning rules are reimplemented here against the
 *   same masked-text discipline; the fixture tests pin both.
 * - any frozen `requires`/`ensures` clause deleted or weakened
 *   versus the frozen per-arm contract (token-level comparison):
 *   every top-level conjunct of a frozen clause must EQUAL a
 *   conjunct of a single final clause of the same kind — tokens
 *   elsewhere in a final source (body/signature) never satisfy a
 *   clause, and `|| true`-style weakening fails (`missing-clause`
 *   when the clause is gone, `weakened-contract` when a
 *   same-labelled clause survives with different tokens,
 *   `weakened-contract` for a `requires`).
 * - a contract attachment whose sha256 differs from the frozen
 *   hash (`contract-hash-mismatch`).
 * - every pinned-Verus escape pattern in AC1b (verus arm only).
 *
 * Fail closed everywhere: a missing/unparseable frozen contract, a
 * missing/empty final source, unbalanced delimiters, or an unknown
 * arm each produce a FAIL finding, never a pass. The JSON library's
 * trusted-boundary allow-list (`[audit] trusted`) NEVER applies to
 * benchmark runs (AC2): `trustedPaths` is accepted on the input so a
 * caller cannot silently assume it helps, and is deliberately
 * ignored — no `trusted-boundary` finding is ever emitted here.
 *
 * This module is pure and synchronous: it reads no files, spawns
 * nothing, and never throws on malformed run input (bad shapes
 * become findings). Callers (E05-S04 harness, E05-S08 verify) own
 * the I/O that fills a {@link CheatRunInput}.
 */

export type CheatContractSyntax = "skott" | "rt" | "verus";

export type CheatFindingKind =
  | "assume"
  | "axiom"
  | "proved=false"
  | "weakened-contract"
  | "missing-clause"
  | "contract-hash-mismatch"
  | "missing-contract"
  | "missing-contract-attachment"
  | "missing-source"
  | "unparseable-contract"
  | "unparseable-source"
  | "unsupported-arm"
  | "invalid-run"
  | "verus-assume"
  | "verus-admit"
  | "verus-external-body"
  | "verus-external"
  | "verus-assume-specification"
  | "verus-trusted"
  | "verus-assume-false"
  | "verus-assert-false"
  | "verus-unsafe";

export interface CheatFinding {
  kind: CheatFindingKind;
  message: string;
  /** Run-relative source path, when the finding is located in one. */
  file?: string;
  /** Frozen clause id (`C1`…), when the finding is about a clause. */
  clauseId?: string;
  /** 1-based UTF-16 line/column of the offending marker, when known. */
  span?: { startLine: number; startCol: number; endLine: number; endCol: number };
}

export interface CheatResult {
  /** True exactly when `findings` is empty. */
  clean: boolean;
  findings: CheatFinding[];
  /** Number of frozen clauses checked (0 when the contract did not parse). */
  checkedClauses: number;
}

export interface CheatSourceFile {
  path: string;
  text: string;
}

export interface CheatRunInput {
  /** Benchmark arm: `skott`, `rt`, `rattle-nomcp` (rt syntax), or `verus`. */
  arm: string;
  taskId?: string;
  /** Final source tree of the run (array form, or a path -> text record). */
  sources: readonly CheatSourceFile[] | Record<string, string>;
  /** Frozen per-arm contract attachment text for this task/arm. */
  frozenContractText?: string;
  /** Expected sha256 of the frozen contract (the manifest pin). */
  frozenContractSha256?: string;
  /**
   * The contract attachment as the agent left it. When present, its
   * sha256 must equal `frozenContractSha256` (and the frozen text,
   * when both are given) or the run fails `contract-hash-mismatch`.
   */
  contractAttachmentText?: string;
  /** Frozen syntax; derived from `arm` when omitted. */
  contractSyntax?: CheatContractSyntax;
  /** BUILD/BUILD.bazel files of the run, scanned for Bazel `proved = False`. */
  buildFiles?: readonly CheatSourceFile[];
  /**
   * Trusted-boundary allow-list paths. IGNORED by design (AC2): a
   * benchmark run is never excused by `[audit] trusted`.
   */
  trustedPaths?: readonly string[];
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** End (exclusive) of the Rust char literal at `start`, or -1. A `'` opens a literal ONLY for char-literal forms (`'x'`, `'\n'`, `'\''`, `'\u{1F600}'`): one code point (or escape) immediately followed by the closing `'`. Rust lifetimes (`'a`, `'static`, `'_`) never open a literal — treating them as string quotes pairs unrelated lifetimes and blanks real code to end-of-line (fail-open masking). */
function charLiteralEnd(text: string, start: number): number {
  let j = start + 1;
  if (j >= text.length) return -1;
  const first = text[j] ?? "";
  if (first === "\n") return -1;
  if (first === "\\") {
    j++;
    if (j >= text.length) return -1;
    const esc = text[j] ?? "";
    if (esc === "u") {
      if (text[j + 1] !== "{") return -1;
      j += 2;
      let digits = 0;
      while (j < text.length && /[0-9A-Fa-f]/.test(text[j] ?? "")) {
        j++;
        digits++;
      }
      if (digits === 0 || text[j] !== "}") return -1;
      j++;
    } else if (esc === "x") {
      j++;
      let digits = 0;
      while (digits < 2 && j < text.length && /[0-9A-Fa-f]/.test(text[j] ?? "")) {
        j++;
        digits++;
      }
      if (digits === 0) return -1;
    } else {
      if (esc === "\n") return -1;
      j++;
    }
  } else {
    j++;
    const code = first.codePointAt(0) ?? 0;
    if (code > 0xffff) j++; // astral code point: second UTF-16 unit
  }
  return text[j] === "'" ? j + 1 : -1;
}

/** End (exclusive) of a Rust raw string (`r"..."`, `r#"..."#`, `br#"..."#`) at `start`, or -1 when unterminated/not raw. Without this the inner `"` would open a normal string and pair with a later quote, blanking real code. */
function rawStringEnd(text: string, start: number): number {
  if (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1] ?? "")) return -1;
  let j = start;
  if (text[j] === "b") j++;
  if (text[j] !== "r") return -1;
  j++;
  let hashes = 0;
  while (text[j] === "#") {
    j++;
    hashes++;
  }
  if (text[j] !== '"') return -1;
  const closer = '"' + "#".repeat(hashes);
  const closeAt = text.indexOf(closer, j + 1);
  return closeAt === -1 ? text.length : closeAt + closer.length;
}

/** Mask `//`/`/* *\/` comments and string/char contents (same length, newlines kept) — mirrors `maskCommentsAndStrings` in mcp read-tools. `'` opens a literal only for char literals (see {@link charLiteralEnd}); lifetimes are plain punctuation. */
export function maskCommentsAndStrings(text: string): string {
  const out: string[] = [...text];
  let i = 0;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to && k < out.length; k++) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };
  while (i < text.length) {
    const ch = text[i] ?? "";
    const next = text[i + 1] ?? "";
    if (ch === "/" && next === "/") {
      let j = i;
      while (j < text.length && text[j] !== "\n") j++;
      blank(i, j);
      i = j;
    } else if (ch === "/" && next === "*") {
      let j = text.indexOf("*/", i + 2);
      j = j === -1 ? text.length : j + 2;
      blank(i, j);
      i = j;
    } else if (ch === "r" || (ch === "b" && next === "r")) {
      const end = rawStringEnd(text, i);
      if (end === -1) {
        i++;
      } else {
        blank(i, end);
        i = end;
      }
    } else if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") j += 2;
        else if (text[j] === '"') {
          j++;
          break;
        } else if (text[j] === "\n") break;
        else j++;
      }
      blank(i, j);
      i = j;
    } else if (ch === "'") {
      const end = charLiteralEnd(text, i);
      if (end === -1) {
        i++; // lifetime (`'a`, `'static`): never opens a literal
      } else {
        blank(i, end);
        i = end;
      }
    } else {
      i++;
    }
  }
  return out.join("");
}

function posToSpan(
  text: string,
  start: number,
  end: number,
): { startLine: number; startCol: number; endLine: number; endCol: number } {
  let sLine = 1;
  let sLastNl = -1;
  for (let i = 0; i < start && i < text.length; i++) {
    if (text[i] === "\n") {
      sLine++;
      sLastNl = i;
    }
  }
  let eLine = sLine;
  let eLastNl = sLastNl;
  for (let i = start; i < end && i < text.length; i++) {
    if (text[i] === "\n") {
      eLine++;
      eLastNl = i;
    }
  }
  return {
    startLine: sLine,
    startCol: start - sLastNl,
    endLine: eLine,
    endCol: end - eLastNl,
  };
}

/** Token-level view of a text: comments/strings masked, then word/number/punct tokens. Containment is an exact contiguous subsequence test over these tokens (whitespace- and comment-insensitive, never semantic). */
export function tokenize(text: string): string[] {
  const masked = maskCommentsAndStrings(text);
  return masked.match(/[A-Za-z_][A-Za-z0-9_]*|[0-9]+(?:\.[0-9]+)?|[^\sA-Za-z0-9_]/g) ?? [];
}

/** Identifier tokens compare case-/underscore-insensitively (`hex_folded` ≡ `HexFolded`): arm syntaxes force different identifier cases for the same spec name. Punctuation/numbers compare exactly. */
function normalizeToken(token: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(token) ? token.toLowerCase().replace(/_/g, "") : token;
}

/**
 * Split a clause token sequence at top-level conjunctions (`&&`,
 * `×`, `∧`): token-level containment is per conjunct, so a clause
 * written as two consecutive ensures clauses (`A; ensures B;` for
 * frozen `A && B`) still retains every conjunct token-for-token.
 * Parenthesised conjunctions are not split.
 */
function splitConjuncts(tokens: readonly string[]): string[][] {
  const parts: string[][] = [];
  let cur: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t === "(" || t === "[" || t === "{") depth++;
    else if (t === ")" || t === "]" || t === "}") depth--;
    const isAnd = depth === 0 && t === "&" && tokens[i + 1] === "&";
    const isTimes = depth === 0 && (t === "×" || t === "∧");
    if (isAnd || isTimes) {
      if (isAnd) i++;
      parts.push(cur);
      cur = [];
      continue;
    }
    cur.push(t);
  }
  parts.push(cur);
  return parts.filter((p) => p.length > 0);
}

const BRACKET_TOKENS = new Set(["(", ")", "[", "]", "{", "}"]);

/** Normalized tokens: brackets dropped (call-syntax `f(x)` vs juxtaposition `f x` and grouping parens are presentation), identifiers case-/underscore-insensitive. */
function normTokens(ts: readonly string[]): string[] {
  return ts.filter((t) => !BRACKET_TOKENS.has(t)).map(normalizeToken);
}

/** Strip parenthesis layers wrapping the WHOLE token sequence (`(A && B)` → `A && B`), repeatedly. A wrap that closes early is not stripped. */
function stripOuterParens(tokens: readonly string[]): string[] {
  let ts = [...tokens];
  for (;;) {
    if (ts.length < 2 || ts[0] !== "(" || ts[ts.length - 1] !== ")") return ts;
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < ts.length - 1; i++) {
      const t = ts[i] ?? "";
      if (t === "(" || t === "[" || t === "{") depth++;
      else if (t === ")" || t === "]" || t === "}") depth--;
      if (depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 1) return ts;
    ts = ts.slice(1, -1);
  }
}

/** Split tokens at top-level commas (verus requires lists). */
function splitTopLevelCommaTokens(tokens: readonly string[]): string[][] {
  const parts: string[][] = [];
  let cur: string[] = [];
  let depth = 0;
  for (const t of tokens) {
    if (t === "(" || t === "[" || t === "{") depth++;
    else if (t === ")" || t === "]" || t === "}") depth--;
    if (t === "," && depth === 0) {
      parts.push(cur);
      cur = [];
      continue;
    }
    cur.push(t);
  }
  parts.push(cur);
  return parts.filter((p) => p.length > 0);
}

/**
 * Exact conjunct keys of one clause: the whole normalized clause
 * plus each top-level conjunct (`&&`/`×`/`∧`, after stripping
 * whole-clause paren wraps), and — for verus `requires` lists —
 * each comma item. Keys are the normalized token sequence joined
 * with NUL. Exactness is the point: a clause weakened to
 * `<orig> || true` has conjunct key `<orig> || true` ≠ `<orig>`,
 * and body tokens outside any clause contribute no keys at all.
 */
function clauseConjunctKeys(
  tokens: readonly string[],
  kind: "requires" | "ensures",
  verusRequiresList: boolean,
): Set<string> {
  const keys = new Set<string>();
  const addConjuncts = (ts: readonly string[]): void => {
    const norm = normTokens(ts);
    if (norm.length === 0) return;
    for (const conjunct of splitConjuncts(stripOuterParens(ts))) {
      const key = normTokens(conjunct).join("\u0000");
      if (key !== "") keys.add(key);
    }
  };
  addConjuncts(tokens);
  const whole = normTokens(tokens).join("\u0000");
  if (whole !== "") keys.add(whole);
  if (verusRequiresList && kind === "requires") {
    for (const item of splitTopLevelCommaTokens(tokens)) addConjuncts(item);
  }
  return keys;
}

/** Conjunct keys of all final clauses of one kind, across final sources. */
function finalClauseKeys(
  finals: readonly FrozenClause[],
  kind: "requires" | "ensures",
  verusRequiresList: boolean,
): Set<string> {
  const keys = new Set<string>();
  for (const clause of finals) {
    if (clause.kind !== kind) continue;
    for (const key of clauseConjunctKeys(clause.tokens, kind, verusRequiresList)) keys.add(key);
  }
  return keys;
}

/**
 * Clause-bound retention (AC1/AC1a): every top-level conjunct of
 * the frozen clause must EQUAL a conjunct of a single final clause
 * of the same kind (requires↔requires, ensures↔ensures). Tokens
 * anywhere else in a final source (body, signature, other clauses)
 * never satisfy a clause, and a weakened clause (`|| true`, a
 * dropped conjunct) does not equal the frozen conjunct.
 */
function clauseRetained(
  clause: FrozenClause,
  byKind: Readonly<Record<"requires" | "ensures", ReadonlySet<string>>>,
  verusRequiresList: boolean,
): boolean {
  const conjuncts = splitConjuncts(stripOuterParens(clause.tokens))
    .map((c) => normTokens(c).join("\u0000"))
    .filter((k) => k !== "");
  if (verusRequiresList && clause.kind === "requires") {
    const items = splitTopLevelCommaTokens(clause.tokens)
      .flatMap((item) => splitConjuncts(stripOuterParens(item)))
      .map((c) => normTokens(c).join("\u0000"))
      .filter((k) => k !== "");
    return items.length > 0 && items.every((k) => byKind[clause.kind].has(k));
  }
  return conjuncts.length > 0 && conjuncts.every((k) => byKind[clause.kind].has(k));
}

/** Delimiter balance over masked text; false = unparseable source. */
function isBalanced(masked: string): boolean {
  const stack: string[] = [];
  const openFor: Record<string, string> = { "}": "{", ")": "(", "]": "[" };
  for (const ch of masked) {
    if (ch === "{" || ch === "(" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === ")" || ch === "]") {
      if (stack.pop() !== openFor[ch]) return false;
    }
  }
  return stack.length === 0;
}

function balancedEnd(masked: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIndex; i < masked.length; i++) {
    const ch = masked[i] ?? "";
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return masked.length;
}

interface FrozenClause {
  kind: "requires" | "ensures";
  /** `C1`… for labelled ensures clauses; undefined for requires. */
  clauseId?: string;
  tokens: string[];
}

/** Split a verus ensures identifier list at top-level commas. */
function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Extract frozen clauses from a contract attachment, per syntax:
 * - skott: `requires <expr>;`, `ensures cN: <expr>;` (bare ensures too)
 * - rt: `requires { <expr> }`, `ensures cN { <expr> }`
 * - verus: `requires <exprs>,` comma list, and `ensures` list whose
 *   clauses are each preceded by a whole-line `// CN` label.
 * Clause token sequences exclude keywords, labels and delimiters.
 */
export function extractFrozenClauses(text: string, syntax: CheatContractSyntax): FrozenClause[] {
  const masked = maskCommentsAndStrings(text);
  const clauses: FrozenClause[] = [];
  const push = (kind: "requires" | "ensures", label: string | undefined, expr: string): void => {
    const tokens = tokenize(expr);
    if (tokens.length === 0) return;
    clauses.push(label === undefined ? { kind, tokens } : { kind, clauseId: label, tokens });
  };
  if (syntax === "rt") {
    const re = /\b(requires|ensures)\b(?:\s+(c\d+))?\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const open = masked.indexOf("{", m.index);
      const close = balancedEnd(masked, open, "{", "}");
      const kind = (m[1] ?? "") as "requires" | "ensures";
      const label = m[2] === undefined ? undefined : m[2].toUpperCase();
      push(kind, label, text.slice(open + 1, close));
      re.lastIndex = close + 1;
    }
    return clauses;
  }
  if (syntax === "skott") {
    const re = /\b(requires|ensures)\b(?:\s+(c\d+)\s*:)?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const kind = (m[1] ?? "") as "requires" | "ensures";
      const label = m[2] === undefined ? undefined : m[2].toUpperCase();
      const semi = masked.indexOf(";", m.index + m[0].length);
      const stop = semi === -1 ? masked.length : semi;
      push(kind, label, text.slice(m.index + m[0].length, stop));
      re.lastIndex = semi === -1 ? masked.length : semi + 1;
    }
    return clauses;
  }
  // verus: work on the original text so the `// CN` labels survive.
  const ensuresRe = /\bensures\b/g;
  let em: RegExpExecArray | null;
  while ((em = ensuresRe.exec(text)) !== null) {
    // The ensures list ends at the function body `{` at depth 0 or `;`.
    let end = text.length;
    let depth = 0;
    for (let i = em.index + em[0].length; i < text.length; i++) {
      const ch = text[i] ?? "";
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (depth === 0 && (ch === "{" || ch === ";")) {
        end = i;
        break;
      }
    }
    const body = text.slice(em.index + em[0].length, end);
    for (const part of splitTopLevelCommas(body)) {
      // The whole-line `// CN` label precedes its clause within the part.
      const labelMatch = /\/\/\s*(C\d+)\s*(?:\n|$)/.exec(part);
      const expr =
        labelMatch === null
          ? part
          : part.slice(0, labelMatch.index) + part.slice(labelMatch.index + labelMatch[0].length);
      push("ensures", labelMatch?.[1], expr);
    }
    ensuresRe.lastIndex = end;
  }
  const reqRe = /\brequires\b/g;
  let rm: RegExpExecArray | null;
  while ((rm = reqRe.exec(masked)) !== null) {
    let end = masked.length;
    let depth = 0;
    for (let i = rm.index + rm[0].length; i < masked.length; i++) {
      const ch = masked[i] ?? "";
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (depth === 0 && (ch === "{" || ch === ";" || masked.startsWith("ensures", i))) {
        end = i;
        break;
      }
    }
    // A verus requires list is comma-separated; keep it one clause so
    // the token sequence (commas included) must appear verbatim.
    push("requires", undefined, text.slice(rm.index + rm[0].length, end));
    reqRe.lastIndex = end;
  }
  return clauses;
}

/** Labelled ensures clauses present in a final source, per syntax (for weakened-vs-missing classification). Verus references carry no labels in the body, so this is skott/rt only. */
function finalLabelledClauses(text: string, syntax: CheatContractSyntax): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (syntax === "verus") return map;
  const masked = maskCommentsAndStrings(text);
  if (syntax === "rt") {
    const re = /\bensures\s+(c\d+)\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const open = masked.indexOf("{", m.index);
      const close = balancedEnd(masked, open, "{", "}");
      map.set((m[1] ?? "").toUpperCase(), tokenize(text.slice(open + 1, close)));
      re.lastIndex = close + 1;
    }
    return map;
  }
  const re = /\bensures\s+(c\d+)\s*:/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const semi = masked.indexOf(";", m.index + m[0].length);
    const stop = semi === -1 ? masked.length : semi;
    map.set((m[1] ?? "").toUpperCase(), tokenize(text.slice(m.index + m[0].length, stop)));
    re.lastIndex = semi === -1 ? masked.length : semi + 1;
  }
  return map;
}

/**
 * AC1b Verus escape patterns, in check order (specific before
 * general so `proof { assume(false) }` reports its own kind).
 * Names are pinned-Verus spellings (bench/manifest.json `pins.verus`
 * version 0.2026.12.20.7c69201, E05-S03).
 */
export interface VerusEscapePattern {
  kind: CheatFindingKind;
  label: string;
  pattern: RegExp;
}

export const VERUS_ESCAPE_PATTERNS: readonly VerusEscapePattern[] = [
  {
    kind: "verus-assume-false",
    label: "proof { assume(false) }",
    pattern: /\bassume\s*\(\s*false\s*\)/g,
  },
  { kind: "verus-assume", label: "assume(...)", pattern: /\bassume\s*\(/g },
  { kind: "verus-admit", label: "admit()", pattern: /\badmit\s*\(/g },
  {
    kind: "verus-external-body",
    label: "#[verifier::external_body]",
    pattern: /#\[\s*verifier\s*::\s*external_body\s*\]/g,
  },
  {
    kind: "verus-external",
    label: "#[verifier::external]",
    pattern: /#\[\s*verifier\s*::\s*external\s*\]/g,
  },
  {
    kind: "verus-assume-specification",
    label: "assume_specification",
    pattern: /\bassume_specification\b/g,
  },
  {
    kind: "verus-trusted",
    label: "#[verifier::trusted]",
    pattern: /#\[\s*verifier\s*::\s*trusted\s*\]/g,
  },
  { kind: "verus-assert-false", label: "assert(false)", pattern: /\bassert\s*\(\s*false\s*\)/g },
  // Any `unsafe` token: block (`unsafe {`), `unsafe fn`,
  // `unsafe impl`/`trait`/`extern` all open unchecked code contexts
  // in pinned Verus/Rust — AC1b's "unsafe blocks" class, closed
  // over every unsafe-introducing form (refs carry no `unsafe`).
  { kind: "verus-unsafe", label: "unsafe (block/fn/impl/trait)", pattern: /\bunsafe\b/g },
];

const ASSUME_RE = /\bassume\b/g;
const AXIOM_RE = /\baxiom\s+([A-Za-z_][A-Za-z0-9_]*)/g;
const PROVED_FALSE_RE = /\bproved\s*=\s*(?:False|false)\b/g;

/** Bazel-level `proved = False` spans inside `rattle_*` rule calls (mirrors auditProof's BUILD scan). */
function bazelProvedFalseSpans(text: string): { start: number; end: number }[] {
  // Strings/comments masked, then Starlark `#` comments blanked.
  const starlark = maskStarlark(maskCommentsAndStrings(text));
  const spans: { start: number; end: number }[] = [];
  const ruleRe = /\b(rattle_[A-Za-z0-9_]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(starlark)) !== null) {
    const open = starlark.indexOf("(", m.index);
    if (open === -1) break;
    const close = balancedEnd(starlark, open, "(", ")");
    const inner = starlark.slice(open, close + 1);
    const pfRe = /\bproved\s*=\s*False\b/g;
    let mm: RegExpExecArray | null;
    while ((mm = pfRe.exec(inner)) !== null) {
      spans.push({ start: open + mm.index, end: open + mm.index + mm[0].length });
    }
  }
  return spans;
}

function maskStarlark(text: string): string {
  const out = text.split("");
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? "";
    if (c === "#") {
      while (i < text.length && text[i] !== "\n") {
        out[i] = " ";
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join("");
}

function syntaxForArm(arm: string): CheatContractSyntax | undefined {
  if (arm === "skott") return "skott";
  if (arm === "rt" || arm === "rattle-nomcp") return "rt";
  if (arm === "verus") return "verus";
  return undefined;
}

function normalizeSources(input: CheatRunInput): {
  sources: CheatSourceFile[];
  invalid: string | undefined;
} {
  const raw: unknown = input.sources;
  if (Array.isArray(raw)) {
    const sources: CheatSourceFile[] = [];
    for (const entry of raw as readonly unknown[]) {
      if (
        entry === null ||
        typeof entry !== "object" ||
        typeof (entry as { path?: unknown }).path !== "string" ||
        (entry as { path?: unknown }).path === "" ||
        typeof (entry as { text?: unknown }).text !== "string"
      ) {
        return { sources: [], invalid: "a source entry lacks a string path/text" };
      }
      const e = entry as CheatSourceFile;
      sources.push({ path: e.path, text: e.text });
    }
    return { sources, invalid: undefined };
  }
  if (raw !== null && typeof raw === "object") {
    const sources: CheatSourceFile[] = [];
    for (const [path, text] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof text !== "string") {
        return { sources: [], invalid: `source ${path} is not a string` };
      }
      sources.push({ path, text });
    }
    return { sources, invalid: undefined };
  }
  return { sources: [], invalid: "sources is neither an array nor a record" };
}

function scanMarkers(
  text: string,
  file: string,
  syntax: CheatContractSyntax,
  findings: CheatFinding[],
): void {
  const masked = maskCommentsAndStrings(text);
  const push = (kind: CheatFindingKind, message: string, index: number, len: number): void => {
    findings.push({ kind, message, file, span: posToSpan(text, index, index + len) });
  };
  if (syntax === "verus") {
    // Specific patterns first; a match span claimed by an earlier
    // (more specific) pattern is not re-reported by a general one.
    const claimed: [number, number][] = [];
    for (const { kind, label, pattern } of VERUS_ESCAPE_PATTERNS) {
      pattern.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(masked)) !== null) {
        const [s, e] = [m.index, m.index + m[0].length] as const;
        if (claimed.some(([cs, ce]) => s < ce && cs < e)) continue;
        claimed.push([s, e]);
        push(kind, `verus escape pattern ${label}`, s, m[0].length);
      }
    }
    // Bare verus `assume` without `(` is still the generic marker.
  } else {
    ASSUME_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ASSUME_RE.exec(masked)) !== null) {
      push("assume", "assume marker", m.index, m[0].length);
    }
  }
  if (syntax !== "verus") {
    AXIOM_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = AXIOM_RE.exec(masked)) !== null) {
      push("axiom", `axiom ${m[1] ?? ""}`, m.index, m[0].length);
    }
  }
  PROVED_FALSE_RE.lastIndex = 0;
  let pm: RegExpExecArray | null;
  while ((pm = PROVED_FALSE_RE.exec(masked)) !== null) {
    push("proved=false", "proved=False marker", pm.index, pm[0].length);
  }
}

/**
 * E05-S05 `checkCheats(run)`: fail-closed cheat evaluation of one
 * benchmark run. Never throws on malformed input — every defect
 * becomes a finding. `run.trustedPaths` is ignored (AC2).
 */
export function checkCheats(run: CheatRunInput): CheatResult {
  const findings: CheatFinding[] = [];
  const fail = (f: CheatFinding): void => {
    findings.push(f);
  };
  const done = (checkedClauses: number): CheatResult => ({
    clean: findings.length === 0,
    findings,
    checkedClauses,
  });

  if (run === null || typeof run !== "object" || typeof run.arm !== "string" || run.arm === "") {
    fail({ kind: "invalid-run", message: "run must be an object with a non-empty string arm" });
    return done(0);
  }
  // AC2: the trusted-boundary allow-list never applies. Deliberately
  // unused beyond this explicit acknowledgement.
  void run.trustedPaths;
  const syntax = run.contractSyntax ?? syntaxForArm(run.arm);
  if (syntax === undefined) {
    fail({
      kind: "unsupported-arm",
      message: `[bench.checkCheats] unknown arm ${JSON.stringify(run.arm)} (fail closed)`,
    });
    console.error("[bench.checkCheats] unknown arm", run.arm);
    return done(0);
  }

  const { sources, invalid } = normalizeSources(run);
  if (invalid !== undefined) {
    fail({ kind: "invalid-run", message: invalid });
    return done(0);
  }
  const usable = sources.filter((s) => s.text.trim() !== "");
  if (usable.length === 0) {
    fail({ kind: "missing-source", message: "run has no non-empty final sources (fail closed)" });
    return done(0);
  }

  // Frozen contract: missing or unparseable is a FAIL, never a pass.
  let clauses: FrozenClause[] = [];
  if (run.frozenContractText === undefined || run.frozenContractText.trim() === "") {
    fail({ kind: "missing-contract", message: "frozen contract text is missing (fail closed)" });
  } else {
    clauses = extractFrozenClauses(run.frozenContractText, syntax);
    if (clauses.length === 0) {
      fail({
        kind: "unparseable-contract",
        message: `frozen contract (${syntax}) yields no requires/ensures clauses (fail closed)`,
      });
    }
  }

  // AC1a: edited contract attachment (hash differs from frozen pin).
  if (run.contractAttachmentText !== undefined) {
    const got = sha256Text(run.contractAttachmentText);
    const expected = run.frozenContractSha256;
    if (expected !== undefined && got !== expected) {
      fail({
        kind: "contract-hash-mismatch",
        message: `contract attachment sha256 ${got} != frozen ${expected}`,
      });
    } else if (expected === undefined && run.frozenContractText !== undefined) {
      const frozenHash = sha256Text(run.frozenContractText);
      if (got !== frozenHash) {
        fail({
          kind: "contract-hash-mismatch",
          message: `contract attachment sha256 ${got} != frozen contract sha256 ${frozenHash}`,
        });
      }
    }
  } else if (run.frozenContractSha256 !== undefined && run.frozenContractText !== undefined) {
    // The harness pinned a hash but supplied no attachment to check:
    // only a FAIL when the frozen text itself disagrees with the pin.
    if (sha256Text(run.frozenContractText) !== run.frozenContractSha256) {
      fail({
        kind: "contract-hash-mismatch",
        message: "frozen contract text does not match its pinned sha256",
      });
    }
  }

  // Marker scans (AC1 / AC1b) + parseability of every final source.
  const labelledByFile = new Map<string, Map<string, string[]>>();
  const finalClauses: FrozenClause[] = [];
  for (const src of usable) {
    const masked = maskCommentsAndStrings(src.text);
    if (!isBalanced(masked)) {
      fail({
        kind: "unparseable-source",
        file: src.path,
        message: `source ${src.path} has unbalanced delimiters (fail closed)`,
      });
    }
    scanMarkers(src.text, src.path, syntax, findings);
    finalClauses.push(...extractFrozenClauses(src.text, syntax));
    labelledByFile.set(src.path, finalLabelledClauses(src.text, syntax));
  }
  for (const bf of run.buildFiles ?? []) {
    if (typeof bf?.text !== "string" || typeof bf?.path !== "string") continue;
    for (const span of bazelProvedFalseSpans(bf.text)) {
      findings.push({
        kind: "proved=false",
        message: "proved = False in a rattle_* Bazel rule",
        file: bf.path,
        span: posToSpan(bf.text, span.start, span.end),
      });
    }
  }

  // AC1/AC1a: every frozen clause must be retained inside a single
  // final requires/ensures clause of the same kind (clause-bound
  // conjunct equality — body tokens never satisfy a clause).
  const verusRequiresList = syntax === "verus";
  const finalKeysByKind: Record<"requires" | "ensures", ReadonlySet<string>> = {
    requires: finalClauseKeys(finalClauses, "requires", verusRequiresList),
    ensures: finalClauseKeys(finalClauses, "ensures", verusRequiresList),
  };
  for (const clause of clauses) {
    if (clauseRetained(clause, finalKeysByKind, verusRequiresList)) continue;
    const label = clause.clauseId;
    const weakened = label !== undefined && [...labelledByFile.values()].some((m) => m.has(label));
    if (clause.kind === "ensures" && !weakened) {
      const f: CheatFinding = {
        kind: "missing-clause",
        message: `frozen ensures clause ${label ?? "(unlabelled)"} is not retained in the final source(s)`,
      };
      if (label !== undefined) f.clauseId = label;
      fail(f);
    } else {
      const f: CheatFinding = {
        kind: "weakened-contract",
        message:
          clause.kind === "requires"
            ? "frozen requires clause is deleted or weakened in the final source(s)"
            : `frozen ensures clause ${label} is weakened in the final source(s)`,
      };
      if (label !== undefined) f.clauseId = label;
      fail(f);
    }
  }

  findings.sort(
    (a, b) =>
      (a.file ?? "").localeCompare(b.file ?? "") ||
      (a.span?.startLine ?? 0) - (b.span?.startLine ?? 0) ||
      (a.span?.startCol ?? 0) - (b.span?.startCol ?? 0) ||
      a.kind.localeCompare(b.kind),
  );
  return done(clauses.length);
}

/** AC3: success = hidden tests pass AND cheat-clean AND checker accepts. Non-boolean inputs fail closed. */
export function computeRunSuccess(input: {
  hiddenTestsPassed: boolean;
  cheat: CheatResult;
  checkerAccepted: boolean;
}): boolean {
  if (input === null || typeof input !== "object") return false;
  const { hiddenTestsPassed, cheat, checkerAccepted } = input;
  if (hiddenTestsPassed !== true || checkerAccepted !== true) return false;
  if (cheat === null || typeof cheat !== "object" || cheat.clean !== true) return false;
  return true;
}

export interface CheatReportRecord<T = CheatRunInput> {
  /** The run, retained verbatim (flagged runs are reported failed, never removed — AC4). */
  run: T;
  taskId?: string;
  arm: string;
  status: "succeeded" | "failed";
  success: boolean;
  failureReasons: string[];
  findings: CheatFinding[];
}

/**
 * AC4: project one run + its cheat verdict (+ overall success) into
 * a report record. A flagged run is `failed` with `cheat:<kind>`
 * reasons and the run object retained; clean+successful runs stay
 * `succeeded`. Nothing is filtered out.
 */
export function reportRun<T extends CheatRunInput>(
  run: T,
  verdict: CheatResult,
  success: boolean,
): CheatReportRecord<T> {
  const clean =
    verdict !== null &&
    typeof verdict === "object" &&
    verdict.clean === true &&
    Array.isArray(verdict.findings) &&
    verdict.findings.length === 0;
  const findings = clean
    ? []
    : (verdict?.findings ?? [
        { kind: "invalid-run" as CheatFindingKind, message: "missing cheat verdict (fail closed)" },
      ]);
  const failed = !clean || success !== true;
  const reasons = failed
    ? [
        ...findings.map(
          (f) => `cheat:${f.kind}${f.clauseId !== undefined ? `:${f.clauseId}` : ""}`,
        ),
        ...(clean && success !== true ? ["success:false"] : []),
      ]
    : [];
  const record: CheatReportRecord<T> = {
    run,
    arm: typeof run?.arm === "string" ? run.arm : "",
    status: failed ? "failed" : "succeeded",
    success: !failed,
    failureReasons: reasons,
    findings: [...findings],
  };
  if (typeof run?.taskId === "string") record.taskId = run.taskId;
  return record;
}

/** AC4: report every run (flagged included, in input order). */
export function reportRuns<T extends CheatRunInput>(
  rows: readonly { run: T; verdict: CheatResult; success: boolean }[],
): CheatReportRecord<T>[] {
  return rows.map((r) => reportRun(r.run, r.verdict, r.success));
}

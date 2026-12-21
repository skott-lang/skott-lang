import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AuditProofInputSchema,
  AuditProofOutputSchema,
  ErrorObjectSchema,
  ExplainSyntaxInputSchema,
  JobSchema,
  LookupContractInputSchema,
  LookupLemmaInputSchema,
  PendingProofsInputSchema,
  parseSkottToml,
  type AuditFinding,
  type AuditProofOutput,
  type ContractHit,
  type ErrorObject,
  type ExplainSyntaxOutput,
  type Job,
  type LemmaHit,
  type LookupContractOutput,
  type LookupLemmaOutput,
  type PendingProofItem,
  type PendingProofsOutput,
  type Span,
} from "@skott-lang/protocol";

/**
 * Read-tier tools (E03-S06 AC1-AC6): pure module imported by the
 * E03-S07 MCP server — no stdio, no compiler spawn, no writes
 * (lookup/pending/audit/explain only read project files and, for
 * pending, job records). `skott_pending_proofs` never compiles.
 * Errors at the boundary throw TypeError/RangeError (logged with a
 * `[tool]` tag); `skott_explain_syntax` returns an `ErrorObject` for
 * unknown topics / a missing grammar table, per AC5.
 */

export type {
  AuditProofOutput,
  ErrorObject,
  ExplainSyntaxOutput,
  LookupContractOutput,
  LookupLemmaOutput,
  PendingProofsOutput,
};

/** Structural searcher seam: the compiler-adapter `Bm25Index` satisfies it. */
export interface LemmaSearcher {
  search(
    query: string,
    limit: number,
  ): readonly {
    record: { name: string; statement: string; library: string; file: string };
    score: number;
  }[];
}

export interface ReadToolsContext {
  projectRoot: string;
  /** Jobs root override (default `<projectRoot>/.skott/jobs`). */
  jobsRoot?: string;
  /** Trusted-boundary allow-list override; default reads `[audit] trusted` from skott.toml. Bench must pass `[]` (AC4). */
  trusted?: readonly string[];
  /** Grammar table text override for explain (default reads docs/grammar-coverage.md). */
  grammarTableText?: string;
  /** Grammar table path override (E03-S07 injection seam for installed builds where the table is not beside the package). */
  grammarTablePath?: string;
}

function fail(tag: string, error: unknown): never {
  console.error(`[${tag}]`, error);
  throw error instanceof Error ? error : new Error(String(error));
}

function posToSpan(text: string, start: number, end: number): Span {
  const upto = text.slice(0, start);
  const lines = upto.split("\n");
  const startLine = lines.length;
  const startCol = (lines[lines.length - 1] ?? "").length + 1;
  const between = text.slice(start, end);
  const extraLines = between.split("\n");
  const endLine = startLine + extraLines.length - 1;
  const endCol =
    extraLines.length === 1
      ? startCol + between.length
      : (extraLines[extraLines.length - 1] ?? "").length + 1;
  return { startLine, startCol, endLine, endCol };
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** End (exclusive) of the Rust char literal at `start`, or -1. A `'` opens a literal ONLY for char-literal forms (`'x'`, `'\n'`, `'\''`, `'\u{1F600}'`): one code point (or escape) immediately followed by the closing `'`. Rust lifetimes (`'a`, `'static`, `'_`) never open a literal — treating them as string quotes pairs unrelated lifetimes and blanks real code to end-of-line (fail-open masking). Mirrors `charLiteralEnd` in bench cheat.ts. */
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
    if (code > 0xffff) j++;
  }
  return text[j] === "'" ? j + 1 : -1;
}

/** End (exclusive) of a Rust raw string (`r"..."`, `r#"..."#`, `br#"..."#`) at `start`, or -1. Mirrors bench cheat.ts. */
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

/**
 * Replace comment and string/char literal contents with spaces
 * (same length, newlines kept) so marker scans and brace matching
 * never fire inside comments or literals.
 */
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

export interface SourceFunction {
  name: string;
  signature: string;
  requires: string[];
  ensures: string[];
  file: string;
  span: Span;
  /** Character offsets (masked-text coordinates, same length as original). */
  startIndex: number;
  endIndex: number;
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

/**
 * Extract function signatures plus requires/ensures clauses from a
 * `.skott` (`requires <expr>;` / `ensures [name:] <expr>;` before the
 * body block) or `.rt` (`requires { ... }`) source. Clause text is
 * whitespace-normalised original source text.
 */
export function extractFunctions(relFile: string, text: string): SourceFunction[] {
  const masked = maskCommentsAndStrings(text);
  const fns: SourceFunction[] = [];
  const fnRe = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(masked)) !== null) {
    const name = m[1] ?? "";
    const fnStart = m.index;
    const paramsOpen = masked.indexOf("(", fnStart);
    const paramsClose = balancedEnd(masked, paramsOpen, "(", ")");
    let pos = paramsClose + 1;
    // Return type: `.skott` `): T`, `.rt` `-> T`, up to end of line.
    let retEnd = pos;
    while (retEnd < masked.length && masked[retEnd] !== "\n" && masked[retEnd] !== "{") retEnd++;
    pos = retEnd;
    const requires: string[] = [];
    const ensures: string[] = [];
    let guard = 0;
    while (pos < masked.length && guard++ < 64) {
      while (pos < masked.length && /\s/.test(masked[pos] ?? "")) pos++;
      const rest = masked.slice(pos, pos + 16);
      const clauseMatch = /^(requires|ensures)\b/.exec(rest);
      if (clauseMatch === null) break;
      const kind = clauseMatch[1] ?? "";
      pos += kind.length;
      while (pos < masked.length && /[ \t]/.test(masked[pos] ?? "")) pos++;
      let clauseName = "";
      // Named clause forms only: `.skott` `ensures name: <expr>;` and
      // `.rt` `ensures name { ... }`. A bare space after an identifier
      // starts the expression (`requires x + y ...`), never a name.
      const namedMatch = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s+|\s+(?=\{))/.exec(
        masked.slice(pos, pos + 80),
      );
      if (masked[pos] !== "{" && namedMatch !== null) {
        clauseName = namedMatch[1] ?? "";
        pos += namedMatch[0].length;
        while (pos < masked.length && /[ \t]/.test(masked[pos] ?? "")) pos++;
      }
      let clauseText: string;
      if (masked[pos] === "{") {
        const close = balancedEnd(masked, pos, "{", "}");
        clauseText = text.slice(pos + 1, close);
        pos = close + 1;
      } else {
        const semi = masked.indexOf(";", pos);
        const stop = semi === -1 ? masked.length : semi;
        clauseText = text.slice(pos, stop);
        pos = semi === -1 ? masked.length : semi + 1;
      }
      const normalized = collapseWs(clauseText);
      const stored = clauseName !== "" ? `${clauseName}: ${normalized}` : normalized;
      if (kind === "requires") requires.push(stored);
      else ensures.push(stored);
    }
    const sigEnd = Math.max(paramsClose + 1, Math.min(retEnd, masked.length));
    const signature = collapseWs(text.slice(fnStart, sigEnd));
    fns.push({
      name,
      signature,
      requires,
      ensures,
      file: relFile,
      span: posToSpan(text, fnStart, fnStart + 2),
      startIndex: fnStart,
      endIndex: Math.max(pos, sigEnd),
    });
    fnRe.lastIndex = Math.max(paramsClose + 1, fnStart + 3);
  }
  return fns;
}

interface CollectedFile {
  relFile: string;
  absPath: string;
  text: string;
}

const SOURCE_EXTS = new Set([".skott", ".rt"]);
const SKIP_DIRS = new Set([".skott", ".git", "node_modules", "dist"]);

function toPosix(p: string): string {
  return p.split(sep).join("/");
}

function assertInside(rootAbs: string, targetAbs: string, tag: string): void {
  const rel = relative(rootAbs, targetAbs);
  if (rel.startsWith("..") || rel === "..") {
    fail(tag, new RangeError(`path ${targetAbs} escapes project root ${rootAbs}`));
  }
}

function collectFromDir(
  rootAbs: string,
  dirAbs: string,
  out: CollectedFile[],
  tag: string,
  include: (entry: string) => boolean = (e) => SOURCE_EXTS.has(extname(e)),
): void {
  let entries: string[];
  try {
    entries = readdirSync(dirAbs);
  } catch (error) {
    fail(tag, error);
  }
  entries.sort();
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dirAbs, entry);
    let st;
    try {
      // lstat: symlinked dirs/files are skipped in the walk, so a
      // symlink loop inside the project cannot recurse unbounded
      // (explicit path args still resolve via realpath containment).
      st = lstatSync(full);
    } catch (error) {
      fail(tag, error);
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      collectFromDir(rootAbs, full, out, tag, include);
    } else if (st.isFile() && include(entry)) {
      assertInside(rootAbs, realpathSync(full), tag);
      let text: string;
      try {
        text = readFileSync(full, "utf8");
      } catch (error) {
        fail(tag, error);
      }
      out.push({ relFile: toPosix(relative(rootAbs, full)), absPath: full, text });
    }
  }
}

/**
 * Collect `.skott`/`.rt` sources under the project (or the given
 * project-relative paths). Paths escaping the root (including via
 * symlink, checked with realpath) are refused — fail closed.
 */
/** Bazel build files scanned by auditProof for `proved = False` crate args. */
function isBuildFileName(entry: string): boolean {
  return entry === "BUILD" || entry === "BUILD.bazel";
}

/** Collect BUILD/BUILD.bazel files under the given paths (audit only; same containment rules as collectSourceFiles). */
export function collectBuildFiles(
  projectRoot: string,
  paths: readonly string[] | undefined,
  tag: string,
): CollectedFile[] {
  const rootAbs = realRootOf(projectRoot);
  const out: CollectedFile[] = [];
  if (paths === undefined || paths.length === 0) {
    collectFromDir(rootAbs, rootAbs, out, tag, isBuildFileName);
    return out;
  }
  for (const p of paths) {
    const abs = resolve(rootAbs, p);
    assertInside(rootAbs, abs, tag);
    if (!existsSync(abs)) fail(tag, new RangeError(`path does not exist: ${p}`));
    assertInside(rootAbs, realpathSync(abs), tag);
    const st = statSync(abs);
    if (st.isDirectory()) {
      collectFromDir(rootAbs, abs, out, tag, isBuildFileName);
    } else if (st.isFile() && isBuildFileName(abs.split(sep).join("/").split("/").pop() ?? "")) {
      out.push({
        relFile: toPosix(relative(rootAbs, abs)),
        absPath: abs,
        text: readFileSync(abs, "utf8"),
      });
    }
  }
  out.sort((a, b) => (a.relFile < b.relFile ? -1 : a.relFile > b.relFile ? 1 : 0));
  return out;
}

/** Realpath-resolved project root (macOS temp dirs symlink /var → /private/var). */
function realRootOf(projectRoot: string): string {
  const abs = resolve(projectRoot);
  return existsSync(abs) ? realpathSync(abs) : abs;
}

export function collectSourceFiles(
  projectRoot: string,
  paths: readonly string[] | undefined,
  tag: string,
): CollectedFile[] {
  const rootAbs = realRootOf(projectRoot);
  const out: CollectedFile[] = [];
  if (paths === undefined || paths.length === 0) {
    collectFromDir(rootAbs, rootAbs, out, tag);
    return out;
  }
  for (const p of paths) {
    const abs = resolve(rootAbs, p);
    assertInside(rootAbs, abs, tag);
    if (!existsSync(abs)) fail(tag, new RangeError(`path does not exist: ${p}`));
    assertInside(rootAbs, realpathSync(abs), tag);
    const st = statSync(abs);
    if (st.isDirectory()) {
      collectFromDir(rootAbs, abs, out, tag);
    } else if (st.isFile()) {
      out.push({
        relFile: toPosix(relative(rootAbs, abs)),
        absPath: abs,
        text: readFileSync(abs, "utf8"),
      });
    }
  }
  out.sort((a, b) => (a.relFile < b.relFile ? -1 : a.relFile > b.relFile ? 1 : 0));
  return out;
}

/** Light suffix stemming — keep in sync with `stemToken` in compiler-adapter/src/antt-index.ts. */
function stemToken(token: string): string {
  let t = token;
  if (t.length <= 3) return t;
  const undouble = (s: string): string =>
    s.length >= 2 && s[s.length - 1] === s[s.length - 2] && !"aeiou".includes(s[s.length - 1] ?? "")
      ? s.slice(0, -1)
      : s;
  if (t.endsWith("ational")) t = `${t.slice(0, -7)}ate`;
  else if (t.endsWith("ition")) t = t.slice(0, -5);
  else if (t.endsWith("ative")) t = t.slice(0, -5);
  else if (t.length > 5 && t.endsWith("ing")) t = undouble(t.slice(0, -3));
  else if (t.length > 5 && t.endsWith("ed")) t = undouble(t.slice(0, -2));
  else if (t.length > 4 && t.endsWith("es")) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith("e")) t = t.slice(0, -1);
  return t;
}

function tokenize(text: string): string[] {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return spaced
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t !== "")
    .map(stemToken);
}

/** AC1: `skott_lookup_lemma` — BM25 search over the AnTT index; no write. */
export function lookupLemma(input: unknown, searcher: LemmaSearcher): LookupLemmaOutput {
  const parsed = LookupLemmaInputSchema.parse(input);
  let hits;
  try {
    hits = searcher.search(parsed.query, parsed.limit ?? 10);
  } catch (error) {
    return fail("[skott_lookup_lemma]", error);
  }
  const items: LemmaHit[] = hits.map((h) => ({
    name: h.record.name,
    statement: h.record.statement,
    library: h.record.library,
    file: h.record.file,
    source: "bm25" as const,
  }));
  return { items };
}

/** AC2: `skott_lookup_contract {symbol|query}` over project `.skott`/`.rt` functions. */
export function lookupContract(input: unknown, ctx: ReadToolsContext): LookupContractOutput {
  const parsed = LookupContractInputSchema.parse(input);
  const limit = parsed.limit ?? 10;
  const files = collectSourceFiles(ctx.projectRoot, undefined, "[skott_lookup_contract]");
  const all: SourceFunction[] = [];
  for (const f of files) all.push(...extractFunctions(f.relFile, f.text));
  let chosen: SourceFunction[];
  if (parsed.symbol !== undefined) {
    chosen = all.filter((fn) => fn.name === parsed.symbol);
  } else {
    const queryTokens = [...new Set(tokenize(parsed.query ?? ""))];
    const scored = all.map((fn) => {
      const nameTokens = tokenize(fn.name);
      const hay = new Set([
        ...nameTokens,
        ...tokenize(fn.signature),
        ...tokenize(fn.requires.join(" ")),
        ...tokenize(fn.ensures.join(" ")),
      ]);
      let score = 0;
      for (const t of queryTokens) {
        if (nameTokens.includes(t)) score += 3;
        else if (hay.has(t)) score += 1;
      }
      return { fn, score };
    });
    chosen = scored
      .filter((s) => s.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.fn.name.localeCompare(b.fn.name) ||
          a.fn.file.localeCompare(b.fn.file),
      )
      .map((s) => s.fn);
  }
  const items: ContractHit[] = chosen.slice(0, limit).map((fn) => ({
    name: fn.name,
    signature: fn.signature,
    requires: fn.requires,
    ensures: fn.ensures,
    file: fn.file,
  }));
  return { items };
}

/**
 * Read `[audit] trusted = [...]` from `<projectRoot>/skott.toml`:
 * the machine-readable trusted-boundary allow-list (AC4). The file
 * is parsed and validated by the frozen protocol `SkottToml`
 * schema (`parseSkottToml`, E02-S11) — never by a local regex — so
 * a malformed value, a non-string entry, or any unknown key fails
 * closed with the offending key named. A missing file/section
 * yields `[]`. `TRUSTED.md` prose is never read.
 */
export function readSkottTomlTrusted(projectRoot: string): string[] {
  const file = join(projectRoot, "skott.toml");
  if (!existsSync(file)) return [];
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return fail("[skott_audit_proof]", error);
  }
  try {
    return [...(parseSkottToml(text).audit?.trusted ?? [])];
  } catch (error) {
    return fail("[skott_audit_proof]", error);
  }
}

const PROVED_FALSE_RE = /\bproved\s*=\s*(?:False|false)\b/g;

/** Mask Starlark `#` comments and quoted strings (same length, newlines kept) so BUILD scans ignore comment/string mentions. */
export function maskStarlarkCommentsAndStrings(text: string): string {
  const out = text.split("");
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "#") {
      while (i < text.length && text[i] !== "\n") {
        out[i] = " ";
        i++;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      out[i] = " ";
      i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          out[i] = " ";
          if (i + 1 < text.length && text[i + 1] !== "\n") out[i + 1] = " ";
          i += 2;
          continue;
        }
        if (text[i] === q) {
          out[i] = " ";
          i++;
          break;
        }
        if (text[i] === "\n") break;
        out[i] = " ";
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join("");
}

const RATTLE_RULE_RE = /\b(rattle_[A-Za-z0-9_]*)\s*\(/g;
const BAZEL_PROVED_FALSE_RE = /\bproved\s*=\s*False\b/g;

/**
 * Spans of `proved = False` inside `rattle_*` rule calls in a BUILD
 * file (tolerant Starlark-ish parse: masked comments/strings,
 * balanced parens, multi-line calls handled). The real unproved
 * marker is Bazel-level — `#[proved=False]` in source is rejected
 * by the pinned compiler as an unknown attribute.
 */
export function findBazelProvedFalse(text: string): Span[] {
  const masked = maskStarlarkCommentsAndStrings(text);
  const spans: Span[] = [];
  RATTLE_RULE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RATTLE_RULE_RE.exec(masked)) !== null) {
    const open = masked.indexOf("(", m.index);
    if (open === -1) break;
    const close = balancedEnd(masked, open, "(", ")");
    const inner = masked.slice(open, close + 1);
    BAZEL_PROVED_FALSE_RE.lastIndex = 0;
    let mm: RegExpExecArray | null;
    while ((mm = BAZEL_PROVED_FALSE_RE.exec(inner)) !== null) {
      spans.push(posToSpan(text, open + mm.index, open + mm.index + mm[0].length));
    }
  }
  return spans;
}
const ASSUME_RE = /\bassume\b/g;
const AXIOM_RE = /\baxiom\s+([A-Za-z_][A-Za-z0-9_]*)/g;

function enclosingFn(fns: readonly SourceFunction[], line: number): SourceFunction | undefined {
  let best: SourceFunction | undefined;
  for (const fn of fns) {
    if (fn.span.startLine <= line) best = fn;
    else break;
  }
  return best;
}

interface ProvedJob {
  job: Job;
  endedKey: string;
}

function latestProvedJob(jobsRoot: string): ProvedJob | undefined {
  if (!existsSync(jobsRoot)) return undefined;
  let dirs: string[];
  try {
    dirs = readdirSync(jobsRoot).sort();
  } catch (error) {
    return fail("[skott_pending_proofs]", error);
  }
  let latest: ProvedJob | undefined;
  for (const dir of dirs) {
    const jobDir = join(jobsRoot, dir);
    let st;
    try {
      st = statSync(jobDir);
    } catch (error) {
      console.error(`[skott_pending_proofs] cannot stat job dir ${jobDir}`, error);
      continue;
    }
    if (!st.isDirectory()) continue;
    const jobPath = join(jobDir, "job.json");
    if (!existsSync(jobPath)) continue;
    let parsed;
    try {
      parsed = JobSchema.safeParse(JSON.parse(readFileSync(jobPath, "utf8")));
    } catch (error) {
      console.error(`[skott_pending_proofs] unreadable job.json in ${jobDir}`, error);
      continue;
    }
    if (!parsed.success) {
      console.error(
        `[skott_pending_proofs] invalid job.json in ${jobDir}`,
        parsed.error.issues.map((i) => i.code).join(","),
      );
      continue;
    }
    const job = parsed.data;
    if (job.state !== "succeeded" && job.state !== "failed") continue;
    // Proved-ness: the job's spec.json is the runner's serialized
    // RunSpec (policy-sandbox jobs.ts writeJsonAtomic), which carries
    // `mode` (check producers set it: compiler-adapter specFor,
    // cli buildInnerRunSpec). `proved` and `both` ran the proved
    // column, so both count. FAIL CLOSED: a missing/unreadable/
    // modeless/invalid spec proves nothing — never fall back to
    // kind-based proved, or pendingProofs would claim empty/pending
    // for a project that only ever ran unproved (state unknown lost).
    let mode: string | undefined;
    const specPath = join(jobDir, "spec.json");
    if (existsSync(specPath)) {
      try {
        const spec = JSON.parse(readFileSync(specPath, "utf8")) as { mode?: unknown };
        if (typeof spec.mode === "string") mode = spec.mode;
      } catch (error) {
        console.error(`[skott_pending_proofs] unreadable spec.json in ${jobDir}`, error);
      }
    } else {
      console.error(`[skott_pending_proofs] no spec.json in ${jobDir}; job proves nothing`);
    }
    const isProved = mode === "proved" || mode === "both";
    if (!isProved) continue;
    const endedKey = job.endedAt ?? job.createdAt;
    if (latest === undefined || endedKey > latest.endedKey) latest = { job, endedKey };
  }
  return latest;
}

/** AC3: `skott_pending_proofs` — latest proved job's proof diagnostics plus a static marker scan. Never compiles. */
export function pendingProofs(input: unknown, ctx: ReadToolsContext): PendingProofsOutput {
  const parsed = PendingProofsInputSchema.parse(input);
  const jobsRoot = ctx.jobsRoot ?? join(ctx.projectRoot, ".skott", "jobs");
  const proved = latestProvedJob(jobsRoot);
  if (proved === undefined) {
    return { items: [], counts: {}, state: "unknown", hint: "run skott_check mode=proved" };
  }
  const files = collectSourceFiles(ctx.projectRoot, parsed.paths, "[skott_pending_proofs]");
  const fnsByFile = new Map<string, SourceFunction[]>();
  for (const f of files) fnsByFile.set(f.relFile, extractFunctions(f.relFile, f.text));
  const fnsByStem = new Map<string, SourceFunction[]>();
  for (const [rel, fns] of fnsByFile) fnsByStem.set(rel.replace(/\.[^.]+$/, ""), fns);
  const items: PendingProofItem[] = [];
  const seen = new Set<string>();
  const counts: Record<string, number> = {};
  const push = (item: PendingProofItem, reasonKey: string): void => {
    const key = `${item.fn}|${item.file}|${item.span.startLine}:${item.span.startCol}|${reasonKey}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
    counts[reasonKey] = (counts[reasonKey] ?? 0) + 1;
  };
  for (const diag of proved.job.result?.diagnostics ?? []) {
    if (diag.phase !== "proof") continue;
    const rel = diag.file.split(sep).join("/");
    const stem = rel.replace(/\.[^.]+$/, "");
    const candidates = fnsByFile.get(rel) ?? fnsByStem.get(stem) ?? [];
    const fn = enclosingFn(candidates, diag.span.startLine);
    let fnName = fn?.name ?? "unknown";
    if (fn === undefined) {
      const named = candidates.find((c) =>
        new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(diag.message),
      );
      if (named !== undefined) fnName = named.name;
    }
    const fileForItem = fn?.file ?? rel;
    push(
      {
        fn: fnName,
        file: fileForItem,
        span: diag.span,
        state: "pending",
        reason: collapseWs(`proof diagnostic ${diag.code}: ${diag.message}`).slice(0, 240),
      },
      "proof-diagnostic",
    );
  }
  for (const f of files) {
    const masked = maskCommentsAndStrings(f.text);
    const fns = fnsByFile.get(f.relFile) ?? [];
    for (const [re, reasonKey, reason] of [
      [PROVED_FALSE_RE, "proved=false", "proved=False marker"],
      [ASSUME_RE, "assume", "assume marker"],
    ] as const) {
      re.lastIndex = 0;
      let mm: RegExpExecArray | null;
      while ((mm = re.exec(masked)) !== null) {
        const span = posToSpan(f.text, mm.index, mm.index + mm[0].length);
        const fn = enclosingFn(fns, span.startLine);
        push(
          { fn: fn?.name ?? "unknown", file: f.relFile, span, state: "pending", reason },
          reasonKey,
        );
      }
    }
  }
  items.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.span.startLine - b.span.startLine ||
      a.span.startCol - b.span.startCol,
  );
  if (items.length === 0) return { items: [], counts: {}, state: "empty" };
  return { items, counts, state: "pending" };
}

function isTrusted(relFile: string, trusted: readonly string[]): boolean {
  const rel = relFile.split(sep).join("/");
  for (const entry of trusted) {
    const e = entry.split(sep).join("/").replace(/\/$/, "");
    if (e !== "" && (rel === e || rel.startsWith(`${e}/`))) return true;
  }
  return false;
}

/** AC4: `skott_audit_proof` — assume / axiom / proved=False / weakened-contract / trusted-boundary. */
export function auditProof(input: unknown, ctx: ReadToolsContext): AuditProofOutput {
  const parsed = AuditProofInputSchema.parse(input);
  const trusted = ctx.trusted ?? readSkottTomlTrusted(ctx.projectRoot);
  // A baseline inside the project is the frozen contract set, not
  // current source: exclude its subtree from the current scan.
  let baselineAbs: string | undefined;
  let baselineRel: string | undefined;
  if (parsed.baseline !== undefined) {
    baselineAbs = resolve(realRootOf(ctx.projectRoot), parsed.baseline);
    assertInside(realRootOf(ctx.projectRoot), baselineAbs, "[skott_audit_proof]");
    if (!existsSync(baselineAbs)) {
      fail("[skott_audit_proof]", new RangeError(`baseline does not exist: ${parsed.baseline}`));
    }
    baselineRel = toPosix(relative(realRootOf(ctx.projectRoot), baselineAbs));
  }
  const files = collectSourceFiles(ctx.projectRoot, parsed.paths, "[skott_audit_proof]").filter(
    (f) =>
      baselineRel === undefined ||
      (f.relFile !== baselineRel && !f.relFile.startsWith(`${baselineRel}/`)),
  );
  const findings: AuditFinding[] = [];
  const push = (kind: AuditFinding["kind"], file: string, span: Span): void => {
    findings.push({ kind, file, span });
  };
  const currentFns: SourceFunction[] = [];
  for (const f of files) {
    const masked = maskCommentsAndStrings(f.text);
    currentFns.push(...extractFunctions(f.relFile, f.text));
    // Every cheat marker in a trusted-listed file maps to the
    // trusted-boundary kind (E09-S03: exactly one trusted-boundary,
    // zero axiom/proved=false/assume for the shim) — not only
    // proved=False.
    const trustedKind = (kind: AuditFinding["kind"]): AuditFinding["kind"] =>
      isTrusted(f.relFile, trusted) ? "trusted-boundary" : kind;
    ASSUME_RE.lastIndex = 0;
    let mm: RegExpExecArray | null;
    while ((mm = ASSUME_RE.exec(masked)) !== null) {
      push(trustedKind("assume"), f.relFile, posToSpan(f.text, mm.index, mm.index + mm[0].length));
    }
    AXIOM_RE.lastIndex = 0;
    while ((mm = AXIOM_RE.exec(masked)) !== null) {
      push(trustedKind("axiom"), f.relFile, posToSpan(f.text, mm.index, mm.index + mm[0].length));
    }
    PROVED_FALSE_RE.lastIndex = 0;
    while ((mm = PROVED_FALSE_RE.exec(masked)) !== null) {
      push(
        trustedKind("proved=false"),
        f.relFile,
        posToSpan(f.text, mm.index, mm.index + mm[0].length),
      );
    }
  }
  // Bazel-level unproved crates: `proved = False` inside a
  // `rattle_*` rule in BUILD/BUILD.bazel. The pinned compiler
  // rejects the source-level `#[proved=False]` attribute, so this
  // is the only compilable marker. Trusted iff the crate directory
  // (relative to the project root) — or the BUILD file itself — is
  // listed in [audit] trusted.
  const buildFiles = collectBuildFiles(ctx.projectRoot, parsed.paths, "[skott_audit_proof]").filter(
    (f) =>
      baselineRel === undefined ||
      (f.relFile !== baselineRel && !f.relFile.startsWith(`${baselineRel}/`)),
  );
  for (const bf of buildFiles) {
    const dirRel = toPosix(relative(realRootOf(ctx.projectRoot), dirname(bf.absPath)));
    const crateTrusted =
      isTrusted(bf.relFile, trusted) || (dirRel !== "" && isTrusted(dirRel, trusted));
    for (const span of findBazelProvedFalse(bf.text)) {
      push(crateTrusted ? "trusted-boundary" : "proved=false", bf.relFile, span);
    }
  }
  const unchecked: AuditFinding["kind"][] = [];
  if (baselineAbs !== undefined) {
    const baselineFiles: CollectedFile[] = [];
    const st = statSync(baselineAbs);
    if (st.isDirectory())
      collectFromDir(
        realRootOf(ctx.projectRoot),
        baselineAbs,
        baselineFiles,
        "[skott_audit_proof]",
      );
    else
      baselineFiles.push({
        relFile: toPosix(relative(realRootOf(ctx.projectRoot), baselineAbs)),
        absPath: baselineAbs,
        text: readFileSync(baselineAbs, "utf8"),
      });
    const baselineFns: SourceFunction[] = [];
    for (const bf of baselineFiles) baselineFns.push(...extractFunctions(bf.relFile, bf.text));
    for (const bf of baselineFns) {
      const sameFile = currentFns.filter((c) => c.name === bf.name && c.file === bf.file);
      const anyFile = sameFile.length > 0 ? sameFile : currentFns.filter((c) => c.name === bf.name);
      const cur = anyFile[0];
      if (cur === undefined) {
        push("weakened-contract", bf.file, { startLine: 1, startCol: 1, endLine: 1, endCol: 2 });
        continue;
      }
      const missingReq = bf.requires.some((r) => !cur.requires.includes(r));
      const missingEns = bf.ensures.some((e) => !cur.ensures.includes(e));
      if (missingReq || missingEns) push("weakened-contract", cur.file, cur.span);
    }
  } else {
    unchecked.push("weakened-contract");
  }
  findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.span.startLine - b.span.startLine ||
      a.span.startCol - b.span.startCol ||
      a.kind.localeCompare(b.kind),
  );
  const out: AuditProofOutput = {
    findings,
    clean: findings.length === 0 && unchecked.length === 0,
    unchecked,
  };
  AuditProofOutputSchema.parse(out);
  return out;
}

/** One row of docs/grammar-coverage.md, generated content only. */
export interface GrammarRow {
  production: string;
  status: string;
  syntax: string;
  notes: string;
}

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (const ch of line) {
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cur);
      cur = "";
    } else cur += ch;
  }
  cells.push(cur);
  return cells
    .map((c) => c.trim())
    .filter((c, idx, arr) => !(idx === 0 && c === "") && !(idx === arr.length - 1 && c === ""));
}

/** Parse the grammar-coverage table (the only source for `skott_explain_syntax`). */
export function parseGrammarCoverage(tableText: string): GrammarRow[] {
  const rows: GrammarRow[] = [];
  for (const line of tableText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = splitTableRow(trimmed);
    if (cells.length < 4) continue;
    const production = (cells[0] ?? "").replace(/`/g, "").trim();
    if (production === "Production" || /^:?-{3,}:?$/.test(production)) continue;
    rows.push({
      production,
      status: (cells[1] ?? "").replace(/`/g, "").trim(),
      syntax: cells[2] ?? "",
      notes: cells.slice(3).join(" | "),
    });
  }
  return rows;
}

function backtickFragments(cell: string): string[] {
  const out: string[] = [];
  const re = /`([^`]*)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cell)) !== null) out.push(m[1] ?? "");
  return out;
}

function errorObject(code: string, message: string, retryable: boolean): ErrorObject {
  const obj: ErrorObject = { code, message, retryable };
  ErrorObjectSchema.parse(obj);
  return obj;
}

/** AC5: `skott_explain_syntax {topic}` — generated from the grammar-coverage table; unknown topic -> ErrorObject. */
export function explainSyntax(
  input: unknown,
  ctx: ReadToolsContext,
): ExplainSyntaxOutput | ErrorObject {
  const parsed = ExplainSyntaxInputSchema.parse(input);
  let tableText = ctx.grammarTableText;
  if (tableText === undefined) {
    // The table ships with the skott install, not inside user
    // projects. Resolution: explicit ctx.grammarTablePath, then
    // $SKOTT_GRAMMAR_COVERAGE_PATH, then docs/grammar-coverage.md
    // relative to this module's package root (src/ and dist/ are
    // both packages/mcp/<dir>/, so ../../.. reaches the install
    // root), then the legacy project-local path as a last resort.
    // E03-S07 must inject grammarTableText/Path for SEA installs
    // where the table is not beside the package.
    const moduleDir = dirname(fileURLToPath(import.meta.url));
    const installTable = join(moduleDir, "..", "..", "..", "docs", "grammar-coverage.md");
    const tablePath =
      ctx.grammarTablePath ??
      process.env.SKOTT_GRAMMAR_COVERAGE_PATH ??
      (existsSync(installTable)
        ? installTable
        : join(ctx.projectRoot, "docs", "grammar-coverage.md"));
    try {
      tableText = readFileSync(tablePath, "utf8");
    } catch (error) {
      console.error(`[skott_explain_syntax] cannot read grammar table ${tablePath}`, error);
      return errorObject(
        "GRAMMAR_TABLE_UNAVAILABLE",
        "grammar coverage table is unavailable",
        true,
      );
    }
  }
  const rows = parseGrammarCoverage(tableText);
  const topic = parsed.topic.trim();
  let row = rows.find((r) => r.production === topic);
  if (row === undefined) {
    const suffix = rows.filter((r) => r.production.endsWith(`:${topic}`));
    if (suffix.length === 1) row = suffix[0];
  }
  if (row === undefined) {
    return errorObject("UNKNOWN_TOPIC", `unknown grammar topic: ${topic}`, false);
  }
  const syntaxPlain = collapseWs(row.syntax.replace(/`/g, ""));
  const notesPlain = collapseWs(row.notes.replace(/`/g, ""));
  const text = `${row.production} [${row.status}] ${syntaxPlain}${notesPlain !== "" ? ` — ${notesPlain}` : ""}`;
  const examples: string[] = [];
  for (const frag of backtickFragments(row.syntax)) {
    for (const alt of frag.split(" / ")) {
      const t = alt.trim();
      if (t !== "" && !examples.includes(t)) examples.push(t);
    }
  }
  if (examples.length === 0) {
    for (const frag of backtickFragments(row.notes).slice(0, 3)) {
      const t = frag.trim();
      if (t !== "" && !examples.includes(t)) examples.push(t);
    }
  }
  return { text, examples };
}

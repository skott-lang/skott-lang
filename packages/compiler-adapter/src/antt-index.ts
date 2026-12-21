import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";

/**
 * AnTT lemma index (E03-S06 AC7): record extraction + in-package BM25
 * + a cache under `<cache>/skott/index/<sha256>/`. No tree file is
 * committed; the cache lives outside the repo. The extractor is reused
 * by E04-S06 for `(goal, lemmas used)` pairs.
 *
 * Extraction rule (docs/read-tier-tools.md): a declaration is a line
 * at indent 0 or 2 matching
 *   `^(modifiers)* NAME {levels}? : STATEMENT...`
 * where modifiers are any of `pub`, `abbrev`, `unfoldable`, `instance`,
 * `axiom` (each optionally repeated, in any order — AnTT sources use
 * e.g. `abbrev pub`, `unfoldable pub`, `instance abbrev pub`). The
 * statement continues over following lines indented MORE than the
 * declaration line and stops at the first line at the declaration's
 * indent (a clause `name ... = ...`, an `unfolding ...` line, the next
 * declaration, or a `from`/`use`/`mod` line). `data`/`record`
 * declarations are not indexed and their indented block (constructors
 * / fields) is skipped. Lines at indent >= 4 (e.g. `where` helpers)
 * are not declarations. `--` comments are stripped before matching.
 */

export interface AnttRecord {
  name: string;
  statement: string;
  library: string;
  file: string;
}

const NOT_A_NAME = new Set([
  "from",
  "use",
  "mod",
  "where",
  "unfolding",
  "data",
  "record",
  "axiom",
  "instance",
  "pub",
  "abbrev",
  "unfoldable",
  "let",
  "in",
]);

const DECL_RE =
  /^(\s*)(?:(pub|abbrev|unfoldable|instance|axiom)\s+)*([^\s:{(=]+)(\s*\{[^{}]*\})?\s*:\s*(.*)$/;
const DATA_RE = /^(\s*)(?:(pub|abbrev|unfoldable|instance)\s+)*(data|record)\s+/;

function stripComment(line: string): string {
  const idx = line.indexOf("--");
  if (idx === -1) return line;
  if (idx === 0 || /\s/.test(line[idx - 1] ?? "")) return line.slice(0, idx);
  return line;
}

function indentOf(line: string): number {
  const m = /^[ ]*/.exec(line);
  return m === null ? 0 : m[0].length;
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Cap a statement so one record cannot bloat the cache unboundedly. */
export const MAX_STATEMENT_CHARS = 1000;

export function extractAnttRecords(text: string, file: string, library: string): AnttRecord[] {
  const records: AnttRecord[] = [];
  const lines = text.split("\n").map(stripComment);
  let skipBlockIndent: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    const indent = indentOf(line);
    if (skipBlockIndent !== null) {
      if (indent > skipBlockIndent) continue;
      skipBlockIndent = null;
    }
    const dataMatch = DATA_RE.exec(line);
    // `data`/`record` may also carry an `instance abbrev` style prefix;
    // the DATA_RE alternation above covers the keyword after prefixes.
    if (dataMatch !== null && indent <= 2) {
      skipBlockIndent = indent;
      continue;
    }
    if (indent > 2) continue;
    const m = DECL_RE.exec(line);
    if (m === null) continue;
    const name = m[3] ?? "";
    if (name === "" || NOT_A_NAME.has(name) || /^[0-9]/.test(name)) continue;
    // A clause line (`name x = ...`) has no colon before `=`; DECL_RE
    // requires the colon, so clause lines already fail. Lines whose
    // "name" is a binder keyword fragment are excluded by NOT_A_NAME.
    const parts: string[] = [m[5] ?? ""];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j] ?? "";
      if (next.trim() === "") {
        // Look ahead: a blank line only continues the statement when
        // the next non-blank line is still deeper-indented.
        let k = j + 1;
        while (k < lines.length && (lines[k] ?? "").trim() === "") k++;
        if (k < lines.length && indentOf(lines[k] ?? "") > indent) {
          j = k;
          continue;
        }
        break;
      }
      if (indentOf(next) <= indent) break;
      parts.push(next.trim());
      j++;
    }
    const statement = collapseWs(parts.join(" ")).slice(0, MAX_STATEMENT_CHARS);
    records.push({ name, statement, library, file });
    i = j - 1;
  }
  return records;
}

/**
 * Light suffix stemming (documented, deterministic): strips common
 * inflectional/derivational suffixes so `reversing`/`reverse`,
 * `appended`/`append`, `addition`/`add` meet. Applied identically to
 * documents and queries. Keep in sync with the copy in
 * `packages/mcp/src/read-tools.ts` (`stemToken`).
 */
export function stemToken(token: string): string {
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

/** Split a name/statement into BM25 tokens: camelCase, `-`/`_` and punctuation split, lowercased, stemmed. */
export function tokenizeForBm25(text: string): string[] {
  const tokens: string[] = [];
  for (const chunk of text.split(/[^\p{L}\p{N}]+/u)) {
    if (chunk === "") continue;
    const spaced = chunk
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
      .replace(/(\p{Lu})(\p{Lu}[\p{Ll}])/gu, "$1 $2");
    for (const piece of spaced.split(/\s+/)) {
      const t = piece.toLowerCase();
      if (t !== "") tokens.push(stemToken(t));
    }
  }
  return tokens;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;
/** Name tokens are repeated this many times so exact-name queries rank first. */
export const NAME_TOKEN_BOOST = 3;

export interface Bm25Hit {
  record: AnttRecord;
  score: number;
}

/** In-package BM25 over AnTT records (no dependency). */
export class Bm25Index {
  readonly records: readonly AnttRecord[];
  private readonly docTokens: string[][];
  private readonly docLen: number[];
  private readonly avgLen: number;
  private readonly idf = new Map<string, number>();

  constructor(records: readonly AnttRecord[]) {
    this.records = records;
    this.docTokens = records.map((r) => {
      const nameTokens = tokenizeForBm25(r.name);
      const boosted: string[] = [];
      for (let k = 0; k < NAME_TOKEN_BOOST; k++) boosted.push(...nameTokens);
      return [...boosted, ...tokenizeForBm25(r.statement), ...tokenizeForBm25(r.library)];
    });
    this.docLen = this.docTokens.map((t) => t.length);
    const total = this.docLen.reduce((a, b) => a + b, 0);
    this.avgLen = records.length === 0 ? 0 : total / records.length;
    const df = new Map<string, number>();
    for (const tokens of this.docTokens) {
      for (const term of new Set(tokens)) df.set(term, (df.get(term) ?? 0) + 1);
    }
    const n = records.length;
    for (const [term, freq] of df) {
      this.idf.set(term, Math.log(1 + (n - freq + 0.5) / (freq + 0.5)));
    }
  }

  search(query: string, limit: number): Bm25Hit[] {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`[antt-index.search] limit must be a positive integer, got ${limit}`);
    }
    const queryTokens = [...new Set(tokenizeForBm25(query))];
    if (queryTokens.length === 0 || this.records.length === 0) return [];
    const scores = new Map<number, number>();
    for (let d = 0; d < this.docTokens.length; d++) {
      const tokens = this.docTokens[d] ?? [];
      const len = this.docLen[d] ?? 0;
      let score = 0;
      for (const term of queryTokens) {
        const idf = this.idf.get(term);
        if (idf === undefined) continue;
        const tf = tokens.filter((t) => t === term).length;
        if (tf === 0) continue;
        const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * len) / Math.max(1, this.avgLen));
        score += idf * ((tf * (BM25_K1 + 1)) / denom);
      }
      if (score > 0) scores.set(d, score);
    }
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit)
      .map(([d, score]) => ({ record: this.records[d]!, score }));
  }

  /** Existence check for Jeeves `lemma-pick` validation (protocol `LemmaIndex`). */
  exists(name: string): boolean {
    return this.records.some((r) => r.name === name);
  }
}

export interface AnttSourceFile {
  /** Path relative to the scanned root, forward slashes. */
  file: string;
  library: string;
  text: string;
}

export function buildAnttRecords(files: readonly AnttSourceFile[]): AnttRecord[] {
  const out: AnttRecord[] = [];
  for (const f of files) out.push(...extractAnttRecords(f.text, f.file, f.library));
  return out;
}

export function buildBm25Index(files: readonly AnttSourceFile[]): Bm25Index {
  return new Bm25Index(buildAnttRecords(files));
}

/** Library name for a root-relative path: first segment, or the root basename for top-level files. */
export function libraryForPath(relFile: string, rootBaseName: string): string {
  const parts = relFile.split("/").filter((p) => p !== "");
  const first = parts.length > 1 ? parts[0] : undefined;
  return first ?? rootBaseName;
}

/** Recursively list `.antt` files under `rootDir` (sorted; symlinks skipped via lstat, so a symlink loop cannot recurse unbounded). */
export function findAnttFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch (error) {
      console.error(`[antt-index.findAnttFiles] cannot read directory ${dir}`, error);
      throw error;
    }
    entries.sort();
    for (const entry of entries) {
      if (entry.startsWith(".") || entry === "node_modules") continue;
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && entry.endsWith(".antt")) out.push(full);
    }
  };
  walk(rootDir);
  out.sort();
  return out;
}

/** Content key: sha256 over sorted `<relpath>\0<sha256(content)>\n` lines. */
export function anttIndexKey(files: readonly { file: string; text: string }[]): string {
  const hash = createHash("sha256");
  const sorted = [...files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  for (const f of sorted) {
    const contentHash = createHash("sha256").update(f.text).digest("hex");
    hash.update(`${f.file}\0${contentHash}\n`);
  }
  return hash.digest("hex");
}

/**
 * Cache dir `<cacheBase>/skott/index/<key>/`. `cacheBase` defaults to
 * `$XDG_CACHE_HOME` or `~/.cache` read at call time (tests redirect
 * HOME / XDG_CACHE_HOME to a temp dir and never touch the real ones).
 */
export function anttIndexCacheDir(
  key: string,
  opts?: { cacheBase?: string; env?: NodeJS.ProcessEnv },
): string {
  const env = opts?.env ?? process.env;
  const base = opts?.cacheBase ?? env.XDG_CACHE_HOME ?? join(homedirFromEnv(env), ".cache");
  return join(base, "skott", "index", key);
}

function homedirFromEnv(env: NodeJS.ProcessEnv): string {
  return env.HOME ?? homedir();
}

export interface EnsureAnttIndexResult {
  index: Bm25Index;
  cacheDir: string;
  key: string;
  fromCache: boolean;
}

/** Shape guard for cached records: every entry must carry string name/statement/library/file, else the cache is rebuilt (a parseable-but-wrong array must never reach Bm25Index tokenization). */
export function isValidAnttRecords(v: unknown): v is AnttRecord[] {
  return (
    Array.isArray(v) &&
    v.every(
      (r) =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as AnttRecord).name === "string" &&
        typeof (r as AnttRecord).statement === "string" &&
        typeof (r as AnttRecord).library === "string" &&
        typeof (r as AnttRecord).file === "string",
    )
  );
}

/**
 * Build (or load) the AnTT index for a tree root. On a cache miss the
 * records are written atomically (tmp + rename) to
 * `<cache>/skott/index/<sha256>/records.json`; on a hit nothing is
 * written. Unreadable tree/files fail loudly (logged, then thrown) —
 * never a silently empty index.
 */
export function ensureAnttIndex(opts: {
  treeRoot: string;
  cacheBase?: string;
  env?: NodeJS.ProcessEnv;
}): EnsureAnttIndexResult {
  const rootBase =
    opts.treeRoot
      .split(sep)
      .filter((p) => p !== "")
      .pop() ?? "antt";
  let absFiles: string[];
  try {
    absFiles = findAnttFiles(opts.treeRoot);
  } catch (error) {
    console.error(`[antt-index.ensureAnttIndex] cannot scan AnTT tree ${opts.treeRoot}`, error);
    throw new Error(`cannot scan AnTT tree at ${opts.treeRoot}`);
  }
  const sources: AnttSourceFile[] = absFiles.map((full) => {
    const rel = relative(opts.treeRoot, full).split(sep).join("/");
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch (error) {
      console.error(`[antt-index.ensureAnttIndex] cannot read ${full}`, error);
      throw new Error(`cannot read AnTT source ${rel}`);
    }
    return { file: rel, library: libraryForPath(rel, rootBase), text };
  });
  const key = anttIndexKey(sources);
  const cacheDir = anttIndexCacheDir(key, {
    ...(opts.cacheBase !== undefined ? { cacheBase: opts.cacheBase } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  });
  const recordsPath = join(cacheDir, "records.json");
  if (existsSync(recordsPath)) {
    try {
      const cached: unknown = JSON.parse(readFileSync(recordsPath, "utf8"));
      if (isValidAnttRecords(cached)) {
        return { index: new Bm25Index(cached), cacheDir, key, fromCache: true };
      }
      console.error(
        `[antt-index.ensureAnttIndex] cache file ${recordsPath} has wrong-shaped records; rebuilding`,
      );
    } catch (error) {
      console.error(
        `[antt-index.ensureAnttIndex] cache file ${recordsPath} unreadable; rebuilding`,
        error,
      );
    }
  }
  const records = buildAnttRecords(sources);
  mkdirSync(cacheDir, { recursive: true });
  const tmp = join(cacheDir, `.records.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(records), "utf8");
  renameSync(tmp, recordsPath);
  writeFileSync(
    join(cacheDir, "meta.json"),
    JSON.stringify({ key, files: sources.length, records: records.length }),
    "utf8",
  );
  return { index: new Bm25Index(records), cacheDir, key, fromCache: false };
}

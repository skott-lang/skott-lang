// Hand-written lexer for the Skott spike subset (and, by design, plain Rust .rt
// files, which the golden tests tokenise with the same lexer).
import { DIAGNOSTIC_CODES } from "./diagnostics.ts";
export interface Token {
  t: "id" | "num" | "str" | "char" | "life" | "punct" | "eof";
  v: string;
  line: number;
  /** 1-based UTF-16 column of the token's first character on its line. */
  col: number;
}

export class LexError extends Error {
  line: number;
  /** SKOTT-T* diagnostic code when this error is a classified rejection. */
  code: string | null;
  /** 1-based UTF-16 column of the offending token (1 when unknown). */
  col: number;
  endCol: number;
  constructor(msg: string, line: number, opts?: { code?: string; col?: number; endCol?: number }) {
    super(`${msg} (line ${line})`);
    this.line = line;
    this.code = opts?.code ?? null;
    this.col = opts?.col ?? 1;
    this.endCol = opts?.endCol ?? this.col + 1;
  }
}

const PUNCTS = [
  "..=",
  "<<=",
  ">>=",
  "::",
  "->",
  "=>",
  "..",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "<<",
  ">>",
  // Unicode contract operators (docs/contract-subset.md rejected rows name
  // them): lexed as puncts so the parser can reject the construct by name
  // with a SKOTT-T0xx span instead of a raw lexer character failure.
  "≡",
  "≢",
  "×",
  "∧",
  "∨",
  "⊎",
  "≤",
  "≥",
  "∀",
  "∃",
  "→",
  "ℕ",
  "ℤ",
  "λ",
];
const SINGLES = new Set("(){}[];,.:+-*/%<>=!&|#@?~^$".split(""));

function skipStringLiteral(src: string, i: number): number {
  let j = i + 1;
  while (j < src.length) {
    const c = src[j]!;
    if (c === "\\") j += 2;
    else if (c === '"') return j + 1;
    else j++;
  }
  return src.length;
}

function skipBlockComment(src: string, i: number): number {
  let depth = 1;
  let j = i + 2;
  while (j < src.length && depth > 0) {
    if (src[j] === "/" && src[j + 1] === "*") {
      depth++;
      j += 2;
    } else if (src[j] === "*" && src[j + 1] === "/") {
      depth--;
      j += 2;
    } else j++;
  }
  return j;
}

/** Index just past a char literal at `src[i] === "'"`, or past a lifetime. */
function skipCharOrLifetime(src: string, i: number): number {
  if (src[i + 1] === "\\") {
    let j = i + 2;
    if (src[j] === "u" && src[j + 1] === "{") {
      j += 2;
      while (j < src.length && src[j] !== "}") j++;
      j++;
    } else if (src[j] === "x") j += 3;
    else j++;
    return src[j] === "'" ? j + 1 : i + 1;
  }
  const cp = src.codePointAt(i + 1);
  if (cp !== undefined && cp !== 0x27 && cp !== 0x0a) {
    const len = cp > 0xffff ? 2 : 1;
    if (src[i + 1 + len] === "'") return i + 2 + len;
  }
  let j = i + 1;
  while (j < src.length && /[A-Za-z0-9_]/.test(src[j] ?? "")) j++;
  return j > i + 1 ? j : i + 1;
}

/**
 * Offset of the `}` matching the `{` whose body starts at `bodyStart`,
 * respecting string literals, char literals and (nested) comments so a
 * brace inside any of them never counts. -1 when unterminated.
 */
export function findRtBlockClose(src: string, bodyStart: number): number {
  let depth = 1;
  let i = bodyStart;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '"') i = skipStringLiteral(src, i);
    else if (c === "'") i = skipCharOrLifetime(src, i);
    else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") i = skipBlockComment(src, i);
    else if (c === "{") {
      depth++;
      i++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return i;
      i++;
    } else i++;
  }
  return -1;
}

/**
 * Blank out every `rt { ... }` escape body (E02-S04 AC2) before lexing:
 * the body is raw Rattle/AnTT text whose symbols (\u2261, \u2227, \u2192,
 * \u00d7, ...) are not Skott tokens and must never reach the lexer. The
 * `rt` keyword, the braces and all newlines/offsets are preserved (same
 * length), so token spans stay exact and the parser slices the verbatim
 * body from the original source. An unterminated block is a coded
 * SKOTT-T002 LexError anchored at the opening brace.
 */
/** One masked `rt { ... }` body: offsets into the source plus the `{` span. */
export interface RtBlockSpan {
  bodyStart: number;
  close: number;
  /** 1-based line of the opening `{`. */
  line: number;
  /** 1-based UTF-16 column of the opening `{`. */
  col: number;
}

function maskRtEscapeBlocks(src: string, spans?: RtBlockSpan[]): string {
  const lineStarts: number[] = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") lineStarts.push(k + 1);
  const posOf = (offset: number): { line: number; col: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - (lineStarts[lo] ?? 0) + 1 };
  };
  let chars: string[] | null = null;
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '"') i = skipStringLiteral(src, i);
    else if (c === "'") i = skipCharOrLifetime(src, i);
    else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") i = skipBlockComment(src, i);
    else if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j] ?? "")) j++;
      if (src.slice(i, j) === "rt") {
        let k = j;
        for (;;) {
          while (k < src.length && /\s/.test(src[k]!)) k++;
          if (src[k] === "/" && src[k + 1] === "/") {
            while (k < src.length && src[k] !== "\n") k++;
          } else if (src[k] === "/" && src[k + 1] === "*") k = skipBlockComment(src, k);
          else break;
        }
        if (src[k] === "{") {
          const close = findRtBlockClose(src, k + 1);
          if (close === -1) {
            const p = posOf(k);
            throw new LexError("unterminated rt { ... } escape block", p.line, {
              code: DIAGNOSTIC_CODES.RT_UNTERMINATED,
              col: p.col,
              endCol: p.col + 1,
            });
          }
          const p = posOf(k);
          spans?.push({ bodyStart: k + 1, close, line: p.line, col: p.col });
          chars ??= src.split("");
          for (let m = k + 1; m < close; m++) {
            if (chars[m] !== "\n" && chars[m] !== "\r") chars[m] = " ";
          }
          i = close + 1;
          continue;
        }
      }
      i = j;
    } else i++;
  }
  return chars === null ? src : chars.join("");
}

export function lex(input: string): Token[] {
  return lexWithRtBlocks(input).toks;
}

/**
 * Lex `input` after masking every `rt { ... }` body, and report the masked
 * spans. The parser MUST capture each reported body as a verbatim rt{} (or
 * reject it coded) — a masked body that no parse consumes would otherwise
 * be silently dropped from the output (E02-S04 follow-up).
 */
export function lexWithRtBlocks(input: string): { toks: Token[]; rtBlocks: RtBlockSpan[] } {
  const rtBlocks: RtBlockSpan[] = [];
  const src = maskRtEscapeBlocks(input, rtBlocks);
  const toks: Token[] = [];
  let i = 0;
  let line = 1;
  // Line-start offsets so each token carries a 1-based column (for spans).
  const lineStarts: number[] = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") lineStarts.push(k + 1);
  const colOf = (idx: number, l: number): number => idx - (lineStarts[l - 1] ?? 0) + 1;
  const push = (t: Token["t"], v: string, l: number, idx: number) =>
    toks.push({ t, v, line: l, col: colOf(idx, l) });

  while (i < src.length) {
    const c = src[i]!;
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const start = line;
      i += 2;
      let depth = 1;
      while (i < src.length && depth > 0) {
        if (src[i] === "\n") line++;
        if (src[i] === "/" && src[i + 1] === "*") {
          depth++;
          i += 2;
          continue;
        }
        if (src[i] === "*" && src[i + 1] === "/") {
          depth--;
          i += 2;
          continue;
        }
        i++;
      }
      if (depth > 0) throw new LexError("unterminated block comment", start);
      continue;
    }
    const startLine = line;
    // String literal (may contain backslash-newline continuations).
    if (c === '"') {
      let j = i + 1;
      let v = '"';
      let closed = false;
      while (j < src.length) {
        const ch = src[j];
        if (ch === "\\") {
          v += ch + (src[j + 1] ?? "");
          if (src[j + 1] === "\n") line++;
          j += 2;
          continue;
        }
        if (ch === '"') {
          v += ch;
          j++;
          closed = true;
          break;
        }
        if (ch === "\n") line++;
        v += ch;
        j++;
      }
      if (!closed) throw new LexError("unterminated string", startLine);
      push("str", v, startLine, i);
      i = j;
      continue;
    }
    // Char literal vs lifetime.
    if (c === "'") {
      let j = i + 1;
      let isChar = false;
      if (src[j] === "\\") {
        let k = j + 2;
        // \n \t \\ \' \0 \x.., \u{..}
        if (src[k - 1] === "u" && src[k] === "{") {
          while (k < src.length && src[k] !== "}") k++;
          k++;
        } else if (src[k - 1] === "x") {
          k += 2;
        } else {
          k = j + 2;
        }
        if (src[k] === "'") isChar = true;
        j = k;
      } else if (src[j + 1] === "'") {
        isChar = true;
        j++;
      }
      if (isChar) {
        push("char", src.slice(i, j + 1), startLine, i);
        i = j + 1;
        continue;
      }
      let j2 = i + 1;
      if (src[j2] === "_") {
        push("life", "'_", startLine, i);
        i = j2 + 1;
        continue;
      }
      while (j2 < src.length && /[A-Za-z0-9_]/.test(src[j2] ?? "")) j2++;
      if (j2 === i + 1) throw new LexError("lone apostrophe", startLine);
      push("life", src.slice(i, j2), startLine, i);
      i = j2;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9_]/.test(src[j] ?? "")) j++;
      // Fractional part only when a digit follows the dot (not `..` / `..=`).
      if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
        j++;
        while (j < src.length && /[0-9_]/.test(src[j] ?? "")) j++;
      }
      if (src[j] === "e" || src[j] === "E") {
        let k = j + 1;
        if (src[k] === "+" || src[k] === "-") k++;
        if (/[0-9]/.test(src[k] ?? "")) {
          j = k;
          while (j < src.length && /[0-9_]/.test(src[j] ?? "")) j++;
        }
      }
      // Integer suffixes (usize, u32, i64, f64...) stay part of the token.
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j] ?? "")) j++;
      push("num", src.slice(i, j), startLine, i);
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j] ?? "")) j++;
      push("id", src.slice(i, j), startLine, i);
      i = j;
      continue;
    }
    let matched = "";
    for (const p of PUNCTS) {
      if (src.startsWith(p, i)) {
        matched = p;
        break;
      }
    }
    if (matched) {
      push("punct", matched, startLine, i);
      i += matched.length;
      continue;
    }
    if (SINGLES.has(c)) {
      push("punct", c, startLine, i);
      i++;
      continue;
    }
    throw new LexError(`unexpected character ${JSON.stringify(c)}`, startLine);
  }
  toks.push({ t: "eof", v: "", line, col: colOf(src.length, line) });
  return { toks, rtBlocks };
}

/** Compare two sources token-for-token (whitespace/comments ignored).
 *  Normalisation: a comma immediately before `)`, `]` or `}` (a trailing
 *  comma) is dropped on both sides -- the emitter's canonical trailing
 *  commas are not semantic differences. */
function significant(toks: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.t === "eof") continue;
    if (t.v === ",") {
      const nxt = toks[i + 1];
      if (nxt && (nxt.v === ")" || nxt.v === "]" || nxt.v === "}")) continue;
    }
    out.push(t);
  }
  return out;
}

export function tokensEqual(a: string, b: string): { equal: boolean; detail: string } {
  const ta = significant(lex(a));
  const tb = significant(lex(b));
  const n = Math.max(ta.length, tb.length);
  for (let k = 0; k < n; k++) {
    const x = ta[k];
    const y = tb[k];
    if (!x || !y) {
      return {
        equal: false,
        detail: `token count differs at ${k}: emitted=${x ? x.v : "<end>"} expected=${y ? y.v : "<end>"}`,
      };
    }
    if (x.t !== y.t || x.v !== y.v) {
      return {
        equal: false,
        detail: `token ${k}: emitted ${JSON.stringify(x.v)} (${x.t}, line ${x.line}) != expected ${JSON.stringify(y.v)} (${y.t}, line ${y.line})`,
      };
    }
  }
  return { equal: true, detail: `${ta.length} tokens equal` };
}

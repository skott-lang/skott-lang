// Hand-written lexer for the Skott spike subset (and, by design, plain Rust .rt
// files, which the golden tests tokenise with the same lexer).
export interface Token {
  t: "id" | "num" | "str" | "char" | "life" | "punct" | "eof";
  v: string;
  line: number;
  /** 1-based UTF-16 column of the token's first character on its line. */
  col: number;
}

export class LexError extends Error {
  line: number;
  constructor(msg: string, line: number) {
    super(`${msg} (line ${line})`);
    this.line = line;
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

export function lex(src: string): Token[] {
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
  return toks;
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

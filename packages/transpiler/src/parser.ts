// Hand-written recursive-descent / Pratt parser for the Skott spike subset.
import {
  findRtBlockClose,
  lexWithRtBlocks,
  LexError,
  type RtBlockSpan,
  type Token,
} from "./lexer.ts";
import { DIAGNOSTIC_CODES } from "./diagnostics.ts";
import type {
  Contract,
  Expr,
  FileAst,
  FnDecl,
  Item,
  Param,
  Pattern,
  ReceiverKind,
  Stmt,
  TypeNode,
  Variant,
} from "./ast.ts";

export class ParseError extends Error {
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
  /** 1-based span of the offending token (single line). */
  span(): { startLine: number; startCol: number; endLine: number; endCol: number } {
    return { startLine: this.line, startCol: this.col, endLine: this.line, endCol: this.endCol };
  }
}

/** A SKOTT-T1xx alias-policy rejection anchored at a token's span. */
export function aliasError(code: string, tok: Token, msg: string): ParseError {
  return new ParseError(msg, tok.line, {
    code,
    col: tok.col,
    endCol: tok.col + Math.max(1, tok.v.length),
  });
}

export type ProductionStatus = "lowered" | "passthrough" | "rejected";

export interface Production {
  /** Registry name: a parse function name, or `alias:<id>` for a spelling decision. */
  name: string;
  /** Owning parse function (for alias rows). */
  fn: string | null;
  status: ProductionStatus;
  syntax: string;
  notes: string;
}

/**
 * Decorator-free registry of every parser production (E02-S03 AC1).
 * `gen-table` renders it to docs/grammar-coverage.md; a test fails when a
 * `parse*` function in this file is not registered here. Alias-spelling
 * decisions (AC2) are productions of the surface grammar in their own rows.
 */
export const PRODUCTIONS: readonly Production[] = [
  {
    name: "parseFile",
    fn: "parseFile",
    status: "lowered",
    syntax: "file := item*",
    notes: "Top level items in source order.",
  },
  {
    name: "parseAttrs",
    fn: "parseAttrs",
    status: "passthrough",
    syntax: "#![...] / #[...]",
    notes: "Attributes emitted verbatim.",
  },
  {
    name: "parseItem",
    fn: "parseItem",
    status: "lowered",
    syntax:
      "item := pub? (namespace | mod | using | record | enum | trait | impl | const | type | fn)",
    notes: "Dispatches on the leading keyword; unknown items are a parse error.",
  },
  {
    name: "parseItemList",
    fn: "parseItemList",
    status: "lowered",
    syntax: "items until '}'",
    notes: "Module bodies.",
  },
  {
    name: "parseUsePath",
    fn: "parseUsePath",
    status: "lowered",
    syntax: "using a::b::{c, d};",
    notes: "Emits Rust `use` with the leading namespace snake-cased.",
  },
  {
    name: "parseRecord",
    fn: "parseRecord",
    status: "lowered",
    syntax: "record Name<T> { f: T, ... } / record Name(T, ...); / record Name {}",
    notes:
      "Emits `struct`; an empty field list is a unit struct (`struct Name;`). Fields snake-cased.",
  },
  {
    name: "parseEnum",
    fn: "parseEnum",
    status: "lowered",
    syntax: "enum Name { V, V(T), V { f: T } }",
    notes: "Variants keep PascalCase; struct-variant fields snake-cased.",
  },
  {
    name: "parseTrait",
    fn: "parseTrait",
    status: "lowered",
    syntax: "trait Name<T>: Supers { ... }",
    notes: "Super-trait bounds pass through raw.",
  },
  {
    name: "parseImpl",
    fn: "parseImpl",
    status: "lowered",
    syntax: "impl<T> Head { ... } / impl<T> Trait for Head where ... { ... }",
    notes:
      "Inline impl bounds stay inline, except a bound carrying an associated-type binding (`Mul<Output = T>`) which lowers to a `where` clause; a written `where` passes through. Associated types keep `type X = T;`.",
  },
  {
    name: "parseWhereClause",
    fn: "parseWhereClause",
    status: "passthrough",
    syntax: "where T: Bound + Bound2",
    notes: "Bounds captured raw up to the body block and emitted verbatim.",
  },
  {
    name: "tryParseFn",
    fn: "tryParseFn",
    status: "lowered",
    syntax:
      "(pub)? (total|partial|static|mut|own)* fn Name<T>(params): Ret requires/ensures ... { }",
    notes:
      "`total` emits #[total]; `mut fn` = &mut self; implicit method receiver = &self; `static fn` = no receiver; `own fn Name(this, ...)` = owned self (`mut self` when the body mutates through this). Contracts lower per docs/contract-subset.md. An iterator factory (`fn CollatzChain(..): Collatz` building a Collatz that implements Iterator) emits as `fn collatz(..) -> impl Iterator<Item = ..>` with call sites renamed — skipped when the target name collides with an existing declaration in the file.",
  },
  {
    name: "parseParam",
    fn: "parseParam",
    status: "lowered",
    syntax: "(in|ref)? (mut)? name: Type",
    notes:
      "`in T` = &T, `ref T` = &mut T; lifetimes retained. Receiver spellings: see alias rows. A receiver spelling in any position but first (or on a free fn) is rejected SKOTT-T110/T111/T114 with a span.",
  },
  {
    name: "parseType",
    fn: "parseType",
    status: "lowered",
    syntax: "Type := path<args> | (tuple) | [T] | [T; len] | dyn T | in T | ref T",
    notes:
      "Array lengths may be identifiers or numeric literals. Numeric consts used only as lengths are inlined and their declarations dropped. A complex type used (>=3x) only as whole parameter/let types under one binding name factors into a synthesised `type Name = ...;` alias — skipped when that name already denotes a declared type in the file.",
  },
  {
    name: "parseTypeArg",
    fn: "parseTypeArg",
    status: "lowered",
    syntax: "generic argument (type | lifetime | number)",
    notes: "Associated bindings (Item = T) pass through the type parser.",
  },
  { name: "parseBlock", fn: "parseBlock", status: "lowered", syntax: "{ stmt* }", notes: "" },
  {
    name: "parseStmt",
    fn: "parseStmt",
    status: "lowered",
    syntax:
      "let (mut)? pat (: Type)? (= expr)? (else block)?; | return expr?; | break/continue; | expr;?",
    notes:
      '`break <value>` is outside the subset and rejected. A typed let feeding a sole-argument `println!("{}", x)` inlines its value into the macro and drops the let — only when the binding has no other use in any remaining statement (whole-scope use count is exactly that one macro argument).',
  },
  {
    name: "parseExpr",
    fn: "parseExpr",
    status: "lowered",
    syntax: "assignment expression",
    notes: "Entry point delegating to parseAssign.",
  },
  {
    name: "parseAssign",
    fn: "parseAssign",
    status: "lowered",
    syntax: "expr (:= | += | -= | *= | /= | %= | <<= | >>=) expr",
    notes: "Right-associative.",
  },
  {
    name: "parseRange",
    fn: "parseRange",
    status: "lowered",
    syntax: "lo..hi | lo..=hi | ..hi | lo..",
    notes:
      "Leading-elision ranges (`..hi`) pass through; an index range starting at literal 0 elides the 0 (s[0..n] -> s[..n]).",
  },
  {
    name: "parseBinary",
    fn: "parseBinary",
    status: "lowered",
    syntax: "Pratt binary operators incl. `as` casts",
    notes: "Contract clauses remap &&/||/==/<=/>= to AnTT operators at emit time.",
  },
  {
    name: "parseUnary",
    fn: "parseUnary",
    status: "lowered",
    syntax: "(- | ! | *) expr | (in|ref) expr",
    notes: "`in e` = &e, `ref e` = &mut e.",
  },
  {
    name: "parsePostfix",
    fn: "parsePostfix",
    status: "lowered",
    syntax: "expr (call | index | ? | .field | .method(args) | .Method<args>(args))",
    notes: "Turbofish with or without `::`. Method/field names snake-cased.",
  },
  {
    name: "tryParseClosureParen",
    fn: "tryParseClosureParen",
    status: "lowered",
    syntax: "(a, b) => body",
    notes:
      "Speculative: only a parenthesised bare-name list followed by `=>` is a closure. Dereferences of a closure parameter in the body hoist onto the emitted Rust pattern ((n) => f[*n] emits |&n| f[n]; **x likewise becomes &&x). A single-parameter closure whose whole body is `param.<n>`, let-bound through a tuple pattern, destructures from that pattern: `let (a, b) = xs.MaxByKey((p) => p.1)` emits `|&(_, b)| b`.",
  },
  {
    name: "parsePrimary",
    fn: "parsePrimary",
    status: "lowered",
    syntax:
      "literals | paths | tuples | arrays | [elem; len] | struct literals | macros | if/while/for/loop/block | closures",
    notes:
      "Array repeat `[elem; len]` lowers verbatim (declared const lengths keep their declared spelling). Macros are captured as balanced token runs and re-emitted with the casing/borrow token rewrite. `this`/PascalCase fields and free functions snake-case at emit time. Struct-update elision: identity fields of the enclosing impl self type (`Pos { Row: this.Row - 1, Col: this.Col }` inside `impl Pos`) collapse to `..self`.",
  },
  {
    name: "parseIf",
    fn: "parseIf",
    status: "lowered",
    syntax: "if (let pat = expr)? { } (else (if | { }))?",
    notes: "Emits Rust if / if let.",
  },
  {
    name: "parseMatch",
    fn: "parseMatch",
    status: "lowered",
    syntax: "switch (expr) { pat (if guard)? => body, ... }",
    notes: "Emits Rust `match`; guards and or-patterns supported.",
  },
  {
    name: "parsePattern",
    fn: "parsePattern",
    status: "lowered",
    syntax:
      "ident | _ | literal/range | (tuple) | [slice] | &pat | Path(args) | Path { fields } | a | b",
    notes: "`mut pat` and `ref pat` bind mutably.",
  },
  {
    name: "parseSource",
    fn: "parseSource",
    status: "lowered",
    syntax: "whole file",
    notes: "Public entry point: lex + parseFile.",
  },
  {
    name: "alias:match",
    fn: "parseMatch",
    status: "passthrough",
    syntax: "match expr { ... }",
    notes:
      "Rust `match` spelling accepted as-is (emits `match`); the native Skott spelling is `switch`. SKOTT-T101 reserved, unused.",
  },
  {
    name: "alias:pipe-closure",
    fn: "parsePrimary",
    status: "rejected",
    syntax: "|a, b| body",
    notes: "SKOTT-T102 with span; write `(a, b) => body`.",
  },
  {
    name: "alias:amp-type",
    fn: "parseType",
    status: "rejected",
    syntax: "&T / &mut T (types and parameters)",
    notes:
      "SKOTT-T103 with span; write `in T` / `ref T`. `&pat` patterns and `&e` borrow expressions are not this alias.",
  },
  {
    name: "alias:arrow-return",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "fn f(...) -> T",
    notes: "SKOTT-T104 with span; write `): T`.",
  },
  {
    name: "alias:struct",
    fn: "parseItem",
    status: "rejected",
    syntax: "struct Name { ... }",
    notes: "SKOTT-T105 with span; write `record`.",
  },
  {
    name: "alias:use",
    fn: "parseItem",
    status: "rejected",
    syntax: "use a::b;",
    notes: "SKOTT-T106 with span; write `using`.",
  },
  {
    name: "alias:owned-receiver-bare-this",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "fn f(this, ...)",
    notes: "SKOTT-T110 with span; the one owned form is `own fn Name(this, ...)`.",
  },
  {
    name: "alias:owned-receiver-own-without-this",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "own fn f(...)",
    notes:
      "SKOTT-T111 with span; `own fn` requires the explicit `(this, ...)` receiver parameter, and is only valid inside an impl or trait (a free `own fn` is rejected).",
  },
  {
    name: "alias:receiver-rust-self",
    fn: "parseParam",
    status: "rejected",
    syntax: "(self) / (&self) / (&mut self) / (mut self) / (&this)",
    notes:
      "SKOTT-T112 with span; receivers are implicit, `mut fn`, `static fn`, or `own fn Name(this, ...)`.",
  },
  {
    name: "alias:receiver-ref-this",
    fn: "parseParam",
    status: "rejected",
    syntax: "(ref this)",
    notes: "SKOTT-T113 with span; write `mut fn Name(...)`.",
  },
  {
    name: "alias:receiver-mut-static-this",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "mut fn f(this) / static fn f(this) / free mut fn",
    notes:
      "SKOTT-T114 with span; `mut fn`/`static fn` take no receiver parameter, and `mut fn` outside an impl/trait is rejected (no self to borrow).",
  },
  {
    name: "contract-rejected:quantifier",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "contract clause with a quantifier: ∀ x … / ∃ x … / (j : ℕ) → …",
    notes:
      "SKOTT-T010 with span (docs/contract-subset.md row 6, Quantifiers). The frozen subset has no quantifier surface syntax.",
  },
  {
    name: "contract-rejected:self-field-model",
    fn: "parseImpl",
    status: "rejected",
    syntax: "impl Model for T { … } / ensures … self.… (model meaning)",
    notes:
      "SKOTT-T011 with span (docs/contract-subset.md row 2, self.field model meaning). No impl Model/ghost surface; write the plain field this.Field.",
  },
  {
    name: "contract-rejected:and-spelling",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "contract clause using ∧",
    notes:
      "SKOTT-T012 with span (docs/contract-subset.md row 4, × vs ∧). Write &&, which lowers to ×.",
  },
  {
    name: "contract-rejected:bare-bool",
    fn: "tryParseFn",
    status: "rejected",
    syntax: "requires/ensures <bare Bool identifier or true/false>;",
    notes:
      "SKOTT-T013 with span (docs/contract-subset.md row 3, Bool vs ≡ true). Bare Bool is not a proposition; write result == true.",
  },
  {
    name: "alias:receiver-in-this",
    fn: "parseParam",
    status: "passthrough",
    syntax: "(in 'a this)",
    notes:
      "Shared receiver with a named lifetime, emitted as `&'a self`; kept because the lifetime is load-bearing. The unadorned `(in this)` also passes through as &self.",
  },
  {
    name: "parseRtBlock",
    fn: "parseRtBlock",
    status: "passthrough",
    syntax: "rt { ... }",
    notes:
      "Escape hatch (E02-S04 AC2): the lexer masks the body before lexing (brace matching respects strings, char literals and comments), so raw Rattle/AnTT symbols never reach the Skott lexer; body emitted byte-verbatim into .rt — mapped as ONE SourceMapV1 segment at item and statement level, and inline with token-aligned segments at expression level; an unterminated block is SKOTT-T002 with span. Supported at item level (top level, mod/impl/trait bodies), as a statement, and as an expression; in any other position (type, array-length type, pattern, macro tokens, raw captures, contract requires/ensures expressions, field access on rt{}) it is SKOTT-T004 — a masked body is never silently dropped (parser guard).",
  },
  {
    name: "parseRtImport",
    fn: "parseRtImport",
    status: "passthrough",
    syntax: 'using "file.rt";',
    notes:
      "Escape hatch (E02-S04 AC2): a quoted .rt path is accepted as an import, emitted as a plain `mod <stem>;`, and the driver (transpileToFiles/CLI) stages the .rt file flattened to `<stem>.rt` next to the generated output so the build sees it; never transpiled. A non-.rt quoted path is a parse error.",
  },
  {
    name: "namespace:file-scoped",
    fn: "parseItem",
    status: "lowered",
    syntax: "namespace X;",
    notes:
      "E02-S04 AC3: allowed only as the first top-level item of a file — the rest of the file nests inside an emitted `mod x { ... }` wrapper (empty `mod x {}` when nothing follows); never dropped silently. A second file-scoped namespace, or one inside a mod/block, is SKOTT-T003 with span. `namespace X { ... }` emits the same wrapper directly.",
  },
  {
    name: "alias:break-value",
    fn: "parseStmt",
    status: "rejected",
    syntax: "break <value>; / continue <value>;",
    notes: "SKOTT-T001 with span (E02-S04 AC1); use a let binding and bare `break;` / `continue;`.",
  },
];

const ASSIGN_OPS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "<<=", ">>="]);

export class Parser {
  toks: Token[];
  pos = 0;
  structLitAllowed = true;
  /** Raw source (for verbatim `rt { ... }` bodies). */
  src: string;
  /** Every `rt { ... }` body the lexer masked, in source order. */
  maskedRtBlocks: RtBlockSpan[];
  /** Body-start offsets actually captured as rt{} by this parse. */
  capturedRtBlocks = new Set<number>();
  lineStarts: number[];

  constructor(src: string) {
    this.src = src;
    try {
      const lexed = lexWithRtBlocks(src);
      this.toks = lexed.toks;
      this.maskedRtBlocks = lexed.rtBlocks;
    } catch (err) {
      // A coded LexError (unterminated rt{} masking, SKOTT-T002) surfaces
      // as a classified ParseError so transpile() returns a diagnostic.
      if (err instanceof LexError && err.code !== null) {
        throw new ParseError(err.message.replace(/ \(line \d+\)$/, ""), err.line, {
          code: err.code,
          col: err.col,
          endCol: err.endCol,
        });
      }
      throw err;
    }
    this.lineStarts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") this.lineStarts.push(i + 1);
  }

  /** 0-based offset of a 1-based (line, col) position. */
  offsetOf(line: number, col: number): number {
    return (this.lineStarts[line - 1] ?? 0) + col - 1;
  }

  /** 1-based (line, col) of a 0-based offset. */
  posOf(offset: number): { line: number; col: number } {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if ((this.lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - (this.lineStarts[lo] ?? 0) + 1 };
  }

  peek(offset = 0): Token {
    return this.toks[Math.min(this.pos + offset, this.toks.length - 1)]!;
  }
  next(): Token {
    const t = this.toks[this.pos]!;
    if (this.pos < this.toks.length - 1) this.pos++;
    return t;
  }
  atEof(): boolean {
    return this.peek().t === "eof";
  }
  is(v: string): boolean {
    return this.peek().v === v && this.peek().t !== "eof";
  }
  isKw(v: string): boolean {
    return this.peek().v === v && this.peek().t === "id";
  }
  eat(v: string): Token | null {
    if (this.is(v)) return this.next();
    return null;
  }
  eatKw(v: string): Token | null {
    if (this.isKw(v)) return this.next();
    return null;
  }
  expect(v: string): Token {
    if (!this.is(v)) {
      throw new ParseError(`expected '${v}' but found '${this.peek().v}'`, this.peek().line);
    }
    return this.next();
  }
  expectKw(v: string): Token {
    if (!this.isKw(v)) {
      throw new ParseError(`expected '${v}' but found '${this.peek().v}'`, this.peek().line);
    }
    return this.next();
  }
  expectIdent(what = "identifier"): Token {
    const t = this.peek();
    if (t.t !== "id") throw new ParseError(`expected ${what} but found '${t.v}'`, t.line);
    return this.next();
  }

  /** Capture raw tokens between balanced delimiters (opening one consumed). */
  captureBalanced(open: string, close: string): Token[] {
    this.expect(open);
    const out: Token[] = [];
    let depth = 1;
    for (;;) {
      const t = this.next();
      if (t.t === "eof") throw new ParseError(`unterminated '${open}'`, t.line);
      if (t.v === open) depth++;
      else if (t.v === close) {
        depth--;
        if (depth === 0) break;
      }
      out.push(t);
    }
    // Raw captures (attrs, macro arguments, use paths) re-emit tokens, so a
    // masked rt body inside one would be dropped — reject it coded.
    this.assertNoRtInTokens(out);
    return out;
  }

  /** Raw inner text of `<...>` (generics), balancing nested angles. */
  captureGenerics(): string {
    this.expect("<");
    const parts: string[] = [];
    let depth = 1;
    let prev: Token | null = null;
    for (;;) {
      const t = this.next();
      if (t.t === "eof") throw new ParseError("unterminated '<'", t.line);
      if (prev?.t === "id" && prev.v === "rt" && t.v === "{") throw this.rtUnsupported(prev);
      prev = t;
      if (t.v === "<") depth++;
      else if (t.v === ">") {
        depth--;
        if (depth === 0) break;
      } else if (t.v === ">>") {
        // `>>` closing two levels: split it. When it also closes the outer
        // generics, only the inner close is inner text (callers re-add `<...>`).
        depth -= 2;
        if (depth <= 0) {
          parts.push(">");
          break;
        }
        parts.push(">>");
        continue;
      }
      parts.push(joinRaw([t]));
    }
    return parts.join(" ").trim();
  }

  /** True when the cursor sits on `rt` immediately followed by `{`. */
  isRtAhead(): boolean {
    return this.isKw("rt") && this.peek(1).v === "{";
  }

  /** SKOTT-T004: an rt{} body in a position that cannot carry it verbatim. */
  rtUnsupported(tok: Token): ParseError {
    return new ParseError(
      "`rt { ... }` escape block is only supported at item, statement or expression level; it cannot appear here — move it to statement/item position",
      tok.line,
      {
        code: DIAGNOSTIC_CODES.RT_POSITION,
        col: tok.col,
        endCol: tok.col + Math.max(1, tok.v.length),
      },
    );
  }

  /** Reject an `rt {` token pair inside a raw-captured token run (macro/attr/generics/where). */
  assertNoRtInTokens(toks: readonly Token[]): void {
    for (let i = 0; i + 1 < toks.length; i++) {
      if (toks[i]!.t === "id" && toks[i]!.v === "rt" && toks[i + 1]!.v === "{") {
        throw this.rtUnsupported(toks[i]!);
      }
    }
  }

  /**
   * End-of-parse guard: every body the lexer masked must have been captured
   * as a verbatim rt{} (item, statement or expression). A masked body that
   * survived parsing uncaptured was silently dropped — reject it coded
   * (SKOTT-T004) instead of ever emitting output without it.
   */
  assertAllRtBlocksCaptured(): void {
    for (const span of this.maskedRtBlocks) {
      if (!this.capturedRtBlocks.has(span.bodyStart)) {
        throw new ParseError(
          "`rt { ... }` escape block is only supported at item, statement or expression level; it cannot appear here — move it to statement/item position",
          span.line,
          { code: DIAGNOSTIC_CODES.RT_POSITION, col: span.col, endCol: span.col + 1 },
        );
      }
    }
  }

  /** Snapshot of captured rt bodies, taken alongside `pos` before a speculative parse. */
  snapshotRtCaptures(): Set<number> {
    return new Set(this.capturedRtBlocks);
  }

  /** Roll captured rt bodies back with `pos` after a failed speculative parse. */
  restoreRtCaptures(snapshot: Set<number>): void {
    this.capturedRtBlocks = new Set(snapshot);
  }

  /** SKOTT-T004 when an rt{} body appears anywhere inside `node` (contract expressions). */
  assertNoRtInExpr(node: unknown): void {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const v of node) this.assertNoRtInExpr(v);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (rec.k === "rtBlock") {
      throw this.rtUnsupported({
        t: "id",
        v: "rt",
        line: typeof rec.line === "number" ? rec.line : 1,
        col: typeof rec.col === "number" ? rec.col : 1,
      });
    }
    for (const v of Object.values(rec)) this.assertNoRtInExpr(v);
  }

  parseFile(): FileAst {
    const items: Item[] = [];
    let first = true;
    while (!this.atEof()) {
      const item = this.parseItem(false, first ? "first" : "top");
      first = false;
      if (item) items.push(item);
      // File-scoped `namespace X;`: everything after it nests inside
      // the emitted `mod x { ... }` wrapper (never dropped silently).
      if (item?.k === "mod" && item.fileScoped === true) {
        item.items = [];
        while (!this.atEof()) {
          const rest = this.parseItem(false, "nested");
          if (rest) item.items.push(rest);
        }
        break;
      }
    }
    this.assertAllRtBlocksCaptured();
    return { items };
  }

  /** `rt { ... }` escape hatch at item level: body captured verbatim. */
  parseRtBlock(line: number): Item {
    const { body, srcSpan } = this.captureRtBody();
    return { k: "rtBlock", body, line, srcSpan };
  }

  /**
   * Consume `rt { ... }` at the cursor and return the verbatim body plus
   * its source span, recording the capture for the end-of-parse guard.
   * Shared by item, statement and expression positions.
   */
  captureRtBody(): {
    body: string;
    srcSpan: { startLine: number; startCol: number; endLine: number; endCol: number };
  } {
    this.next(); // 'rt'
    const open = this.expect("{");
    const bodyStart = this.offsetOf(open.line, open.col) + 1;
    // Same brace matching the lexer used to mask the body: strings, char
    // literals and comments never count a brace.
    const closeIdx = findRtBlockClose(this.src, bodyStart);
    if (closeIdx === -1) {
      throw new ParseError("unterminated rt { ... } escape block", open.line, {
        code: DIAGNOSTIC_CODES.RT_UNTERMINATED,
        col: open.col,
        endCol: open.col + 1,
      });
    }
    const body = this.src.slice(bodyStart, closeIdx);
    this.capturedRtBlocks.add(bodyStart);
    // Advance the token cursor past the matching '}' token.
    while (!this.atEof() && this.offsetOf(this.peek().line, this.peek().col) <= closeIdx) {
      this.next();
    }
    const s = this.posOf(bodyStart);
    const e = this.posOf(closeIdx);
    return {
      body,
      srcSpan: { startLine: s.line, startCol: s.col, endLine: e.line, endCol: e.col },
    };
  }

  /** `using "file.rt";` — a `.rt` file import (passthrough, no transpile). */
  parseRtImport(line: number): Item {
    this.next(); // 'using'
    const tok = this.next();
    const raw = tok.v;
    const inner =
      raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    const stem = inner.split("/").pop()?.split("\\").pop()?.replace(/\.rt$/, "") ?? "";
    if (
      tok.t !== "str" ||
      inner === "" ||
      !inner.endsWith(".rt") ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(stem)
    ) {
      throw new ParseError(
        `rt import must be a quoted .rt path, e.g. using "file.rt"; (got ${raw})`,
        tok.line,
        { col: tok.col, endCol: tok.col + Math.max(1, raw.length) },
      );
    }
    this.expect(";");
    return { k: "rtImport", path: inner, line };
  }

  parseAttrs(): { attrs: string[]; inner: string | null } {
    const attrs: string[] = [];
    let inner: string | null = null;
    while (this.is("#")) {
      const hashLine = this.next().line;
      if (this.eat("!")) {
        const toks = this.captureBalanced("[", "]");
        inner = "#![" + joinRaw(toks) + "]";
        void hashLine;
        break; // an inner attribute is a whole item; outer attrs belong to the next item
      } else {
        const toks = this.captureBalanced("[", "]");
        attrs.push("#[" + joinRaw(toks) + "]");
      }
    }
    return { attrs, inner };
  }

  parseItem(inTrait: boolean, placement: "first" | "top" | "nested" = "nested"): Item | null {
    const start = this.peek();
    const { attrs, inner } = this.parseAttrs();
    if (inner !== null) return { k: "innerAttr", text: inner, line: start.line };

    let isPub = false;
    if (this.eatKw("pub")) isPub = true;

    // namespace X;  (file-scoped: parseFile nests the rest inside `mod x {}`)
    // | namespace X { ... }
    if (this.isKw("namespace")) {
      const nsTok = this.next();
      const name = this.expectIdent("namespace name");
      if (this.is(";")) {
        // File-scoped form: only as the first top-level item of the file.
        // A second one, or one inside a mod/block, is rejected loudly
        // (SKOTT-T003) — never an empty wrapper with items outside it.
        if (placement !== "first") {
          throw new ParseError(
            "file-scoped `namespace X;` is only allowed as the first top-level item of a file; use `namespace X { ... }` for a nested module",
            nsTok.line,
            {
              code: DIAGNOSTIC_CODES.NAMESPACE_SCOPE,
              col: nsTok.col,
              endCol: nsTok.col + Math.max(1, nsTok.v.length),
            },
          );
        }
        this.next();
        return {
          k: "mod",
          attrs,
          isPub,
          name: name.v,
          items: null,
          line: start.line,
          fileScoped: true,
        };
      }
      this.expect("{");
      const items = this.parseItemList();
      this.expect("}");
      return { k: "mod", attrs, isPub, name: name.v, items, line: start.line };
    }
    if (this.isKw("mod")) {
      this.next();
      const name = this.expectIdent("module name");
      if (this.eat(";"))
        return { k: "mod", attrs, isPub, name: name.v, items: null, line: start.line };
      this.expect("{");
      const items = this.parseItemList();
      this.expect("}");
      return { k: "mod", attrs, isPub, name: name.v, items, line: start.line };
    }
    if (this.isKw("use")) {
      throw aliasError(
        DIAGNOSTIC_CODES.USE_KEYWORD,
        this.peek(),
        "Rust spelling 'use' is a rejected alias; write 'using' instead",
      );
    }
    if (this.isKw("rt") && this.peek(1).v === "{") {
      return this.parseRtBlock(start.line);
    }
    if (this.isKw("using") && this.peek(1).t === "str") {
      return this.parseRtImport(start.line);
    }
    if (this.isKw("using")) {
      this.next();
      const text = this.parseUsePath();
      this.expect(";");
      return { k: "use", text, line: start.line };
    }
    if (this.isKw("struct")) {
      throw aliasError(
        DIAGNOSTIC_CODES.STRUCT_KEYWORD,
        this.peek(),
        "Rust spelling 'struct' is a rejected alias; write 'record' instead",
      );
    }
    if (this.isKw("record")) {
      this.next();
      return this.parseRecord(attrs, isPub, start.line);
    }
    if (this.isKw("enum")) {
      this.next();
      return this.parseEnum(attrs, isPub, start.line);
    }
    if (this.isKw("trait")) {
      this.next();
      return this.parseTrait(attrs, isPub, start.line);
    }
    if (this.isKw("impl")) {
      this.next();
      return this.parseImpl(start.line);
    }
    if (this.isKw("const") && !this.fnAhead()) {
      this.next();
      const name = this.expectIdent("const name");
      let ty: TypeNode | null = null;
      if (this.eat(":")) ty = this.parseType();
      this.expect("=");
      const value = this.parseExpr();
      this.expect(";");
      return { k: "const", attrs, isPub, name: name.v, ty, value, line: start.line };
    }
    if (this.isKw("type") && !inTrait) {
      this.next();
      const name = this.expectIdent("type alias name");
      const generics = this.is("<") ? this.captureGenerics() : null;
      this.expect("=");
      const ty = this.parseType();
      this.expect(";");
      return { k: "alias", attrs, isPub, name: name.v, generics, ty, line: start.line };
    }
    if (this.isKw("type") && inTrait) {
      this.next();
      const name = this.expectIdent("associated type name");
      this.expect("=");
      const ty = this.parseType();
      this.expect(";");
      return { k: "assocType", name: name.v, ty, line: start.line };
    }
    // Function: modifiers already partly consumed (pub). total/partial/static/mut/own may follow.
    const fn = this.tryParseFn(attrs, isPub, inTrait);
    if (fn) return fn;
    throw new ParseError(
      `unsupported top-level construct starting with '${this.peek().v}'`,
      start.line,
    );
  }

  fnAhead(): boolean {
    let i = this.pos;
    while (i < this.toks.length) {
      const v = this.toks[i]!.v;
      if (v === "fn") return true;
      if (
        v === "total" ||
        v === "partial" ||
        v === "static" ||
        v === "mut" ||
        v === "own" ||
        v === "async"
      ) {
        i++;
        continue;
      }
      return false;
    }
    return false;
  }

  parseItemList(): Item[] {
    const items: Item[] = [];
    while (!this.is("}") && !this.atEof()) {
      const it = this.parseItem(false);
      if (it) items.push(it);
    }
    return items;
  }

  parseUsePath(): string {
    const parts: string[] = [];
    const first = this.expectIdent("use path");
    parts.push(first.v);
    while (this.is("::")) {
      this.next();
      if (this.is("{")) {
        const toks = this.captureBalanced("{", "}");
        parts.push("::{" + joinRaw(toks) + "}");
        break;
      }
      parts.push("::" + this.expectIdent("use path segment").v);
    }
    return parts.join("");
  }

  parseRecord(attrs: string[], isPub: boolean, line: number): Item {
    const name = this.expectIdent("record name");
    const generics = this.is("<") ? this.captureGenerics() : null;
    if (this.is("(")) {
      // Tuple record / tuple struct.
      this.next();
      const fields: TypeNode[] = [];
      while (!this.is(")")) {
        fields.push(this.parseType());
        if (!this.eat(",")) break;
      }
      this.expect(")");
      this.eat(";");
      return {
        k: "record",
        attrs,
        isPub,
        name: name.v,
        generics,
        fields: null,
        tupleFields: fields,
        line,
      };
    }
    this.expect("{");
    const fields: { name: string; ty: TypeNode; line: number }[] = [];
    while (!this.is("}")) {
      const fLine = this.peek().line;
      if (this.eatKw("pub")) void 0;
      const fname = this.expectIdent("field name");
      this.expect(":");
      const ty = this.parseType();
      fields.push({ name: fname.v, ty, line: fLine });
      if (!this.eat(",")) break;
    }
    this.expect("}");
    this.eat(";");
    return { k: "record", attrs, isPub, name: name.v, generics, fields, tupleFields: null, line };
  }

  parseEnum(attrs: string[], isPub: boolean, line: number): Item {
    const name = this.expectIdent("enum name");
    const generics = this.is("<") ? this.captureGenerics() : null;
    this.expect("{");
    const variants: Variant[] = [];
    while (!this.is("}")) {
      const vLine = this.peek().line;
      const vname = this.expectIdent("variant name");
      const variant: Variant = {
        name: vname.v,
        kind: "unit",
        fields: [],
        structFields: [],
        line: vLine,
      };
      if (this.is("(")) {
        this.next();
        variant.kind = "tuple";
        while (!this.is(")")) {
          variant.fields.push(this.parseType());
          if (!this.eat(",")) break;
        }
        this.expect(")");
      } else if (this.is("{")) {
        this.next();
        variant.kind = "struct";
        while (!this.is("}")) {
          const fLine = this.peek().line;
          const fname = this.expectIdent("variant field name");
          this.expect(":");
          const ty = this.parseType();
          variant.structFields.push({ name: fname.v, ty, line: fLine });
          if (!this.eat(",")) break;
        }
        this.expect("}");
      }
      variants.push(variant);
      if (!this.eat(",")) break;
    }
    this.expect("}");
    this.eat(";");
    return { k: "enum", attrs, isPub, name: name.v, generics, variants, line };
  }

  parseTrait(attrs: string[], isPub: boolean, line: number): Item {
    const name = this.expectIdent("trait name");
    const generics = this.is("<") ? this.captureGenerics() : null;
    let supers: string | null = null;
    if (this.eat(":")) {
      const parts: string[] = [];
      for (;;) {
        parts.push(joinRaw([this.next()]));
        if (this.is("+")) {
          this.next();
          parts.push("+");
          continue;
        }
        break;
      }
      supers = parts.join(" ");
    }
    this.expect("{");
    const items: Item[] = [];
    while (!this.is("}")) {
      const it = this.parseItem(true);
      if (it) items.push(it);
    }
    this.expect("}");
    return { k: "trait", attrs, isPub, name: name.v, generics, supers, items, line };
  }

  /** Raw `where <bounds>` text up to (not consuming) the opening `{`. */
  parseWhereClause(): string {
    this.expectKw("where");
    const toks: Token[] = [];
    let depth = 0;
    for (;;) {
      const t = this.peek();
      if (t.t === "eof") throw new ParseError("unterminated 'where' clause", t.line);
      if (depth === 0 && t.v === "{") {
        const prev = toks[toks.length - 1];
        if (prev?.t === "id" && prev.v === "rt") throw this.rtUnsupported(prev);
        break;
      }
      if (t.v === "<" || t.v === "(" || t.v === "[") depth++;
      else if (t.v === ">" || t.v === ")" || t.v === "]" || t.v === ">>")
        depth -= t.v === ">>" ? 2 : 1;
      toks.push(this.next());
    }
    this.assertNoRtInTokens(toks);
    return joinRaw(toks);
  }

  parseImpl(line: number): Item {
    const headTok = this.peek();
    const generics = this.is("<") ? this.captureGenerics() : null;
    const head = this.parseType();
    // docs/contract-subset.md row 2 (rejected): `impl Model for T` has the
    // self.field model meaning; the subset has no Model/ghost surface.
    const headIsModel = head.k === "named" && head.path[head.path.length - 1] === "Model";
    if (headIsModel) {
      throw aliasError(
        DIAGNOSTIC_CODES.CONTRACT_SELF_FIELD,
        headTok,
        "'impl Model' (self.field model meaning) is rejected by the frozen contract subset (docs/contract-subset.md row 2); there is no Model/ghost surface syntax — write the plain field this.<field>",
      );
    }
    let traitPath: TypeNode | null = null;
    let selfTy = head;
    if (this.eatKw("for")) {
      traitPath = head;
      selfTy = this.parseType();
    }
    const whereClause = this.isKw("where") ? this.parseWhereClause() : null;
    this.expect("{");
    const items: Item[] = [];
    while (!this.is("}")) {
      const it = this.parseItem(true);
      if (it) items.push(it);
    }
    this.expect("}");
    return { k: "impl", generics, head: selfTy, traitPath, whereClause, items, line };
  }
  /**
   * Reject the token-level rejected constructs of docs/contract-subset.md
   * in the upcoming contract clause (up to its terminating `;` at depth 0),
   * naming the construct with a contract-subset SKOTT-T01x code (see diagnostics.ts) and the token's span:
   * quantifiers (∀/∃/→, SKOTT-T010, row 6), the self.field model meaning
   * (a literal `self` in a clause, SKOTT-T011, row 2) and the ∧ spelling
   * (SKOTT-T012, row 4). The bare-Bool row (SKOTT-T013) is checked on the
   * parsed expression in tryParseFn, where the clause shape is known.
   */
  rejectContractConstructs(): void {
    let depth = 0;
    for (let i = this.pos; i < this.toks.length; i++) {
      const t = this.toks[i]!;
      if (t.t === "eof") break;
      if (depth === 0 && t.v === ";") break;
      if (t.v === "(" || t.v === "[" || t.v === "{") depth++;
      else if (t.v === ")" || t.v === "]" || t.v === "}") depth--;
      if (t.v === "∀" || t.v === "∃" || t.v === "→" || t.v === "->") {
        throw aliasError(
          DIAGNOSTIC_CODES.CONTRACT_QUANTIFIER,
          t,
          "quantifier in a contract clause is rejected by the frozen contract subset (docs/contract-subset.md row 6, Quantifiers); the subset has no quantifier surface syntax",
        );
      }
      if (t.v === "∧") {
        throw aliasError(
          DIAGNOSTIC_CODES.CONTRACT_AND_SPELLING,
          t,
          "the '∧' conjunction spelling is rejected by the frozen contract subset (docs/contract-subset.md row 4, × vs ∧); write '&&', which lowers to ×",
        );
      }
      if (t.t === "id" && t.v === "self") {
        throw aliasError(
          DIAGNOSTIC_CODES.CONTRACT_SELF_FIELD,
          t,
          "'self' with the model meaning (self.field) in a contract clause is rejected by the frozen contract subset (docs/contract-subset.md row 2); write the plain field this.<field> instead",
        );
      }
    }
  }

  tryParseFn(attrs: string[], isPub: boolean, inMethodCtx: boolean): FnDecl | null {
    const start = this.peek();
    let isTotal = false;
    let sawModifier = false;
    let modReceiver: ReceiverKind | null = null;
    // Modifiers: total | partial | static | mut | own (any order, before `fn`).
    for (;;) {
      if (this.isKw("total")) {
        this.next();
        isTotal = true;
        sawModifier = true;
        continue;
      }
      if (this.isKw("partial")) {
        this.next();
        sawModifier = true;
        continue;
      }
      if (this.isKw("static")) {
        this.next();
        modReceiver = "none";
        sawModifier = true;
        continue;
      }
      if (this.isKw("mut")) {
        this.next();
        modReceiver = "mut";
        sawModifier = true;
        continue;
      }
      if (this.isKw("own")) {
        this.next();
        modReceiver = "owned";
        sawModifier = true;
        continue;
      }
      if (this.isKw("async")) {
        this.next();
        sawModifier = true;
        continue;
      }
      break;
    }
    if (!this.isKw("fn")) {
      if (sawModifier) throw new ParseError("expected 'fn' after modifiers", start.line);
      return null;
    }
    this.next();
    const name = this.expectIdent("function name");
    let generics = this.is("<") ? this.captureGenerics() : null;
    if (this.peek().t === "life") {
      const lifes: string[] = [];
      while (this.peek().t === "life") {
        lifes.push(this.next().v);
        if (!this.eat(",")) break;
      }
      generics = lifes.join(", ");
    }
    // Lifetimes may appear as fn generics too (fn walk<'a>(...)).
    this.expect("(");
    const params: Param[] = [];
    while (!this.is(")")) {
      params.push(this.parseParam());
      if (!this.eat(",")) break;
    }
    this.expect(")");
    let ret: TypeNode | null = null;
    if (this.is("->")) {
      throw aliasError(
        DIAGNOSTIC_CODES.ARROW_RETURN,
        this.peek(),
        "Rust arrow '->' return is a rejected alias; write '): Type' instead",
      );
    } else if (this.eat(":")) {
      ret = this.parseType();
    }
    const whereClause = this.isKw("where") ? this.parseWhereClause() : null;
    // Contracts (Skott): requires <expr>;  ensures [name:] <expr>;
    const contracts: Contract[] = [];
    for (;;) {
      if (this.isKw("requires") || this.isKw("ensures")) {
        const kw = this.next();
        const kind = kw.v as "requires" | "ensures";
        let cname: string | null = null;
        // Optional clause name: identifier immediately followed by ':'.
        if (this.peek().t === "id" && this.peek(1).v === ":") {
          cname = this.next().v;
          this.next();
        }
        this.rejectContractConstructs();
        const saved = this.structLitAllowed;
        this.structLitAllowed = false;
        const expr = this.parseExpr();
        this.structLitAllowed = saved;
        // An rt{} anywhere in a contract expression cannot splice into the
        // lowered proposition — reject it coded (SKOTT-T004) with its span.
        this.assertNoRtInExpr(expr);
        // docs/contract-subset.md row 3 (rejected): a bare Bool identifier
        // (or bare true/false) is not a proposition. Grouping parens do
        // not change the clause's top-level shape, so unwrap them first:
        // ensures (result); and ((true)) are bare Bools too.
        let bareBool: Expr = expr;
        while (bareBool.k === "paren") bareBool = bareBool.expr;
        if (
          bareBool.k === "ident" ||
          (bareBool.k === "lit" && (bareBool.v === "true" || bareBool.v === "false"))
        ) {
          throw aliasError(
            DIAGNOSTIC_CODES.CONTRACT_BARE_BOOL,
            kw,
            "bare Bool as a proposition is rejected by the frozen contract subset (docs/contract-subset.md row 3, Bool vs ≡ true); write 'result == true' instead of a bare Bool",
          );
        }
        const lastTok = this.toks[this.pos - 1] ?? kw;
        this.expect(";");
        contracts.push({
          kind,
          name: cname,
          expr,
          line: kw.line,
          col: kw.col,
          endLine: lastTok.line,
          endCol: lastTok.col + Math.max(1, lastTok.v.length),
        });
        continue;
      }
      break;
    }
    let body: Stmt[] | null = null;
    if (this.is("{")) body = this.parseBlock();
    else this.expect(";");
    // Receiver-spelling policy (E02-S03 AC2): the one owned form is
    // `own fn Name(this, ...)`; `mut fn` / implicit defaults cover the rest.
    const firstParam = params[0];
    const sawOwn = modReceiver === "owned";
    // A receiver spelling anywhere but first position is misplaced:
    // reject here (SKOTT-T110 + span) instead of emitting a typeless
    // `this` parameter downstream.
    for (let pi = 1; pi < params.length; pi++) {
      const p = params[pi]!;
      if (!p.isReceiver) continue;
      throw aliasError(
        DIAGNOSTIC_CODES.RECEIVER_BARE_THIS,
        p.col !== undefined ? { t: "id", v: "this", line: p.line, col: p.col } : start,
        "a receiver parameter ('this') is only valid as the first parameter of 'own fn Name(this, ...)' inside an impl/trait",
      );
    }
    // Receiver forms need a method context: a free `own fn`/`mut fn`
    // (or an explicit receiver parameter) would emit an invalid free
    // `fn f(self)`, so reject instead of accepting it.
    if (sawOwn && !inMethodCtx) {
      throw aliasError(
        DIAGNOSTIC_CODES.OWN_RECEIVER,
        start,
        "'own fn Name(this, ...)' is only valid inside an impl or trait (a free fn has no owned self)",
      );
    }
    if (modReceiver === "mut" && !inMethodCtx) {
      throw aliasError(
        DIAGNOSTIC_CODES.RECEIVER_MUT_STATIC_THIS,
        start,
        "'mut fn' (&mut self) is only valid inside an impl or trait; a free fn has no receiver",
      );
    }
    if (firstParam?.isReceiver && !inMethodCtx && !sawOwn) {
      throw aliasError(
        DIAGNOSTIC_CODES.RECEIVER_BARE_THIS,
        firstParam.col !== undefined
          ? { t: "id", v: "this", line: firstParam.line, col: firstParam.col }
          : start,
        "an explicit receiver parameter is only valid inside an impl or trait; write 'own fn Name(this, ...)' there",
      );
    }
    if (sawOwn && !(firstParam?.isReceiver && firstParam.receiverSpelling === "plain-this")) {
      throw aliasError(
        DIAGNOSTIC_CODES.OWN_RECEIVER,
        start,
        "'own fn' requires an explicit '(this, ...)' receiver parameter (the one owned-receiver spelling)",
      );
    }
    if ((modReceiver === "mut" || modReceiver === "none") && firstParam?.isReceiver) {
      throw aliasError(
        DIAGNOSTIC_CODES.RECEIVER_MUT_STATIC_THIS,
        start,
        "'mut fn'/'static fn' take no receiver parameter; drop the '(this)' parameter",
      );
    }
    if (!sawOwn && firstParam?.isReceiver && firstParam.receiverSpelling === "plain-this") {
      throw aliasError(
        DIAGNOSTIC_CODES.RECEIVER_BARE_THIS,
        firstParam.col !== undefined
          ? { t: "id", v: "this", line: firstParam.line, col: firstParam.col }
          : start,
        "a bare '(this)' parameter is a rejected owned-receiver spelling; write 'own fn Name(this, ...)'",
      );
    }
    // Receiver resolution.
    let receiver: ReceiverKind | null = null;
    let receiverLifetime: string | null = null;
    const first = params[0];
    if (first && first.isReceiver) {
      receiver = first.receiver;
      receiverLifetime = first.lifetime;
      params.shift();
    } else if (modReceiver !== null) {
      receiver = modReceiver;
    } else if (inMethodCtx) {
      receiver = "shared";
    }
    void inMethodCtx;
    return {
      k: "fn",
      attrs,
      isPub,
      isTotal,
      name: name.v,
      generics,
      params,
      receiver,
      receiverLifetime,
      ret,
      whereClause,
      contracts,
      body,
      line: start.line,
    };
  }

  parseParam(): Param {
    const start = this.peek();
    let lifetime: string | null = null;
    let borrowMut: boolean | null = null; // null = no borrow keyword
    let mutable = false;
    // Borrow prefixes: in | ref | & [mut] [&'a], optional lifetime.
    let borrowKind: "in" | "ref" | "amp" | null = null;
    if (this.isKw("in")) {
      this.next();
      borrowMut = false;
      borrowKind = "in";
    } else if (this.isKw("ref")) {
      this.next();
      borrowMut = true;
      borrowKind = "ref";
    } else if (this.is("&")) {
      const ampTok = this.peek();
      this.next();
      borrowMut = this.eatKw("mut") !== null;
      borrowKind = "amp";
      // `&T` in a parameter type is the rejected Rust spelling (SKOTT-T103);
      // `&self`-family receiver spellings are SKOTT-T112 (checked below once
      // the name is known, so the span names the receiver).
      void ampTok;
    }
    if (borrowMut !== null && this.peek().t === "life") lifetime = this.next().v;
    else if (this.peek().t === "life" && borrowMut !== null) lifetime = this.next().v;
    if (this.eatKw("mut")) mutable = true;
    const nameTok = this.expectIdent("parameter name");
    if (nameTok.v === "self") {
      throw aliasError(
        DIAGNOSTIC_CODES.RECEIVER_RUST_SELF,
        nameTok,
        "Rust receiver spelling 'self' is rejected; Skott receivers are implicit or 'own fn Name(this, ...)'",
      );
    }
    if (nameTok.v === "this") {
      if (mutable) {
        throw aliasError(
          DIAGNOSTIC_CODES.RECEIVER_RUST_SELF,
          nameTok,
          "Rust receiver spelling 'mut self' is rejected; write 'own fn Name(this, ...)' or 'mut fn Name(...)'",
        );
      }
      if (borrowKind === "amp") {
        throw aliasError(
          DIAGNOSTIC_CODES.RECEIVER_RUST_SELF,
          nameTok,
          "Rust receiver spelling '&self' is rejected; Skott receivers are implicit or 'own fn Name(this, ...)'",
        );
      }
      if (borrowKind === "ref") {
        throw aliasError(
          DIAGNOSTIC_CODES.RECEIVER_REF_THIS,
          nameTok,
          "receiver spelling 'ref this' is rejected; write 'mut fn Name(...)' for &mut self",
        );
      }
      const receiver: ReceiverKind = borrowKind === null ? "owned" : "shared";
      return {
        name: "this",
        ty: null,
        isReceiver: true,
        receiver,
        lifetime,
        mutable: false,
        line: start.line,
        receiverSpelling: borrowKind === "in" ? "in-this" : "plain-this",
        col: nameTok.col,
      };
    }
    if (borrowKind === "amp") {
      throw aliasError(
        DIAGNOSTIC_CODES.AMP_TYPE,
        start,
        "Rust type spelling '&T' is a rejected alias; write 'in T' (shared) or 'ref T' (mutable) instead",
      );
    }
    this.expect(":");
    let ty = this.parseType();
    if (borrowMut !== null) {
      ty = { k: "borrow", mut: borrowMut, lifetime, inner: ty, line: start.line };
    }
    return {
      name: nameTok.v,
      ty,
      isReceiver: false,
      receiver: "none",
      lifetime: null,
      mutable,
      line: start.line,
    };
  }

  parseType(): TypeNode {
    const start = this.peek();
    if (this.isRtAhead()) throw this.rtUnsupported(start);
    // Borrow prefixes, possibly stacked (e.g. in 'a T, ref Vec<in T> handled at inner level).
    let borrow: { mut: boolean; lifetime: string | null } | null = null;
    if (this.isKw("in")) {
      this.next();
      borrow = { mut: false, lifetime: null };
    } else if (this.isKw("ref")) {
      this.next();
      borrow = { mut: true, lifetime: null };
    } else if (this.is("&")) {
      throw aliasError(
        DIAGNOSTIC_CODES.AMP_TYPE,
        this.peek(),
        "Rust type spelling '&T' is a rejected alias; write 'in T' (shared) or 'ref T' (mutable) instead",
      );
    }
    if (borrow && this.peek().t === "life") borrow.lifetime = this.next().v;
    let base: TypeNode;
    if (this.peek().t === "life") {
      base = { k: "lifetime", v: this.next().v, line: start.line };
    } else if (this.isKw("dyn")) {
      this.next();
      const inner = this.parseType();
      base = { k: "dyn", inner, line: start.line };
    } else if (this.isKw("impl")) {
      this.next();
      base = this.parseType();
    } else if (this.is("(")) {
      this.next();
      const elems: TypeNode[] = [];
      while (!this.is(")")) {
        elems.push(this.parseType());
        if (!this.eat(",")) break;
      }
      this.expect(")");
      base = { k: "tuple", elems, line: start.line };
    } else if (this.is("[")) {
      this.next();
      const inner = this.parseType();
      let len: string | null = null;
      if (this.eat(";")) {
        if (this.isRtAhead()) throw this.rtUnsupported(this.peek());
        const lenTok = this.peek();
        if (lenTok.t !== "id" && lenTok.t !== "num") {
          throw new ParseError(`expected array length but found '${lenTok.v}'`, lenTok.line);
        }
        len = this.next().v;
      }
      this.expect("]");
      base = { k: "array", inner, len, line: start.line };
    } else {
      const seg = this.expectIdent("type name");
      const path = [seg.v];
      while (this.is("::")) {
        this.next();
        if (this.is("<")) break;
        const s = this.expectIdent("type path segment");
        path.push(s.v);
        if (this.is("<") && this.peek(1).t === "punct") break;
      }
      const args: TypeNode[] = [];
      if (this.is("<")) {
        this.next();
        while (!this.is(">") && !this.is(">>")) {
          args.push(this.parseTypeArg());
          if (!this.eat(",")) break;
        }
        if (this.is(">>")) {
          this.toks[this.pos] = { ...this.peek(), v: ">" };
        } else this.expect(">");
      }
      base = { k: "named", path, args, line: start.line };
    }
    if (borrow)
      return {
        k: "borrow",
        mut: borrow.mut,
        lifetime: borrow.lifetime,
        inner: base,
        line: start.line,
      };
    return base;
  }

  parseTypeArg(): TypeNode {
    const start = this.peek();
    if (this.peek().t === "life") return { k: "lifetime", v: this.next().v, line: start.line };
    if (this.peek().t === "num") return { k: "num", v: this.next().v, line: start.line };
    // Associated-type binding `Item = T` inside generic args: keep as named raw.
    return this.parseType();
  }

  parseBlock(): Stmt[] {
    this.expect("{");
    const stmts: Stmt[] = [];
    while (!this.is("}")) {
      if (this.atEof()) throw new ParseError("unterminated block", this.peek().line);
      stmts.push(this.parseStmt());
    }
    this.expect("}");
    return stmts;
  }

  parseStmt(): Stmt {
    const start = this.peek();
    // `rt { ... }` in statement position: verbatim block-level escape.
    if (this.isRtAhead()) {
      const { body, srcSpan } = this.captureRtBody();
      // Statement form followed by `.F` is field access on rt{} (SKOTT-T004),
      // same rejection as the expression postfix path.
      if (this.is(".")) throw this.rtUnsupported(start);
      this.eat(";");
      return { k: "rtBlock", body, line: start.line, srcSpan };
    }
    if (this.is(";")) {
      this.next();
      return { k: "empty", line: start.line };
    }
    if (this.isKw("let")) {
      this.next();
      const mutable = this.eatKw("mut") !== null;
      const pattern = this.parsePattern();
      let ty: TypeNode | null = null;
      if (this.eat(":")) ty = this.parseType();
      let value: Expr | null = null;
      let elseBody: Stmt[] | null = null;
      if (this.eat("=")) value = this.parseExpr();
      if (this.eatKw("else")) elseBody = this.parseBlock();
      this.expect(";");
      return { k: "let", mutable, pattern, ty, value, elseBody, line: start.line };
    }
    if (this.isKw("return")) {
      this.next();
      let value: Expr | null = null;
      if (!this.is(";") && !this.is("}")) value = this.parseExpr();
      this.eat(";");
      return { k: "return", value, line: start.line };
    }
    if (this.isKw("break") || this.isKw("continue")) {
      const kw = this.next();
      let label: string | null = null;
      if (this.peek().t === "life") label = this.next().v;
      if (!this.is(";")) {
        // break/continue with a value expression is outside the subset.
        throw aliasError(
          DIAGNOSTIC_CODES.BREAK_VALUE,
          kw,
          "'break <value>' is outside the Skott spike subset; use a let binding and 'break;' instead",
        );
      }
      this.expect(";");
      return kw.v === "break"
        ? { k: "break", label, line: start.line }
        : { k: "continue", label, line: start.line };
    }
    const expr = this.parseExpr();
    const semi = this.eat(";") !== null;
    return { k: "expr", expr, semi, line: start.line };
  }
  parseExpr(): Expr {
    return this.parseAssign();
  }

  parseAssign(): Expr {
    const line = this.peek().line;
    const left = this.parseRange();
    if (ASSIGN_OPS.has(this.peek().v) && this.peek().t === "punct") {
      const op = this.next().v;
      const right = this.parseAssign();
      return { k: "binary", op, left, right, line };
    }
    return left;
  }

  binPrec(op: string): number {
    switch (op) {
      case "..":
      case "..=":
        return 2;
      case "||":
        return 3;
      case "&&":
        return 4;
      case "|":
        return 5;
      case "^":
        return 6;
      case "&":
        return 7;
      case "==":
      case "!=":
        return 8;
      case "<":
      case ">":
      case "<=":
      case ">=":
        return 9;
      case "<<":
      case ">>":
        return 10;
      case "+":
      case "-":
        return 11;
      case "*":
      case "/":
      case "%":
        return 12;
      case "as":
        return 13;
      default:
        return -1;
    }
  }

  parseRange(): Expr {
    // Leading-elision range (`..hi` / `..=hi`): no left operand.
    if (this.is("..") || this.is("..=")) {
      const opTok = this.next();
      const inclusive = opTok.v === "..=";
      let hi: Expr | null = null;
      if (!this.is(",") && !this.is(")") && !this.is("]") && !this.is("}") && !this.is(";")) {
        hi = this.parseBinary(3);
      }
      return { k: "range", lo: null, hi, inclusive, line: opTok.line };
    }
    let left = this.parseBinary(3);
    if (this.is("..") || this.is("..=")) {
      const opTok = this.next();
      const inclusive = opTok.v === "..=";
      let hi: Expr | null = null;
      // A following primary that cannot be a binary operand still parses as range end;
      // stop if the next token would start a new statement anyway.
      if (!this.is(",") && !this.is(")") && !this.is("]") && !this.is("}") && !this.is(";")) {
        hi = this.parseBinary(3);
      }
      left = { k: "range", lo: left, hi, inclusive, line: opTok.line };
    }
    return left;
  }

  parseBinary(minPrec: number): Expr {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      const op = t.v;
      // `as` cast: keyword-shaped identifier.
      if (op === "as" && t.t === "id") {
        if (13 < minPrec) break;
        this.next();
        const ty = this.parseType();
        left = { k: "cast", expr: left, ty, line: t.line };
        continue;
      }
      const prec = this.binPrec(op);
      if (prec < minPrec || prec < 0) break;
      this.next();
      const right = this.parseBinary(prec + 1);
      left = { k: "binary", op, left, right, line: t.line };
    }
    return left;
  }

  parseUnary(): Expr {
    const t = this.peek();
    if (t.t === "punct" && (t.v === "-" || t.v === "!" || t.v === "*")) {
      this.next();
      const expr = this.parseUnary();
      return { k: "unary", op: t.v, expr, line: t.line };
    }
    if (this.is("&")) {
      this.next();
      const mut = this.eatKw("mut") !== null;
      if (this.peek().t === "life") this.next(); // lifetime on a borrow expr: dropped by emitter (rare)
      const expr = this.parseUnary();
      return { k: "unary", op: mut ? "&mut" : "&", expr, line: t.line };
    }
    if (this.isKw("in")) {
      this.next();
      if (this.peek().t === "life") this.next();
      return { k: "unary", op: "&", expr: this.parseUnary(), line: t.line };
    }
    if (this.isKw("ref")) {
      this.next();
      return { k: "unary", op: "&mut", expr: this.parseUnary(), line: t.line };
    }
    return this.parsePostfix();
  }

  parsePostfix(): Expr {
    let expr = this.parsePrimary();
    for (;;) {
      const t = this.peek();
      if (this.is("(")) {
        this.next();
        const savedLit = this.structLitAllowed;
        this.structLitAllowed = true;
        const args: Expr[] = [];
        while (!this.is(")")) {
          args.push(this.parseExpr());
          if (!this.eat(",")) break;
        }
        this.structLitAllowed = savedLit;
        this.expect(")");
        expr = { k: "call", callee: expr, args, line: t.line };
        continue;
      }
      if (this.is("[")) {
        this.next();
        const savedLit = this.structLitAllowed;
        this.structLitAllowed = true;
        const idx = this.parseExpr();
        this.structLitAllowed = savedLit;
        this.expect("]");
        expr = { k: "index", obj: expr, idx, line: t.line };
        continue;
      }
      if (this.is("?")) {
        this.next();
        expr = { k: "try", expr, line: t.line };
        continue;
      }
      if (this.is(".")) {
        // `rt { ... }.F`: the verbatim body is not a field-access receiver
        // expression — reject coded (SKOTT-T004) instead of splicing.
        let recv: Expr = expr;
        while (recv.k === "paren") recv = recv.expr;
        if (recv.k === "rtBlock") {
          throw this.rtUnsupported({
            t: "id",
            v: "rt",
            line: recv.line,
            col: recv.col ?? recv.srcSpan.startCol,
          });
        }
        this.next();
        const nameTok = this.next();
        if (nameTok.t !== "id" && nameTok.t !== "num") {
          throw new ParseError(
            `expected field/method name after '.', got '${nameTok.v}'`,
            nameTok.line,
          );
        }
        let turbofish: string | null = null;
        if (this.is("::") && this.peek(1).v === "<") {
          this.next();
          turbofish = this.captureGenerics();
        } else if (this.is("<")) {
          // Skott turbofish without `::`: .Collect<String>() -- speculative,
          // only kept when a call argument list follows the generics.
          const save = this.pos;
          const savedRt = this.snapshotRtCaptures();
          try {
            const tf = this.captureGenerics();
            if (this.is("(")) turbofish = tf;
            else {
              this.pos = save;
              this.restoreRtCaptures(savedRt);
            }
          } catch {
            this.pos = save;
            this.restoreRtCaptures(savedRt);
          }
        }
        if (this.is("(")) {
          this.next();
          const savedLit = this.structLitAllowed;
          this.structLitAllowed = true;
          const args: Expr[] = [];
          while (!this.is(")")) {
            args.push(this.parseExpr());
            if (!this.eat(",")) break;
          }
          this.structLitAllowed = savedLit;
          this.expect(")");
          expr = {
            k: "methodCall",
            obj: expr,
            name: nameTok.v,
            turbofish,
            args,
            line: nameTok.line,
          };
        } else if (turbofish !== null) {
          throw new ParseError("turbofish without call is outside the spike subset", nameTok.line);
        } else {
          expr = { k: "field", obj: expr, name: nameTok.v, line: nameTok.line };
        }
        continue;
      }
      break;
    }
    return expr;
  }

  tryParseClosureParen(): Expr | null {
    const save = this.pos;
    const savedRt = this.snapshotRtCaptures();
    const line = this.peek().line;
    this.next(); // (
    const params: { name: string; pattern: Pattern }[] = [];
    let ok = true;
    if (!this.is(")")) {
      for (;;) {
        if (this.peek().t !== "id") {
          ok = false;
          break;
        }
        const nm = this.next().v;
        const pat: Pattern = { k: "ident", name: nm, mutable: false, line };
        params.push({ name: nm, pattern: pat });
        if (!this.eat(",")) break;
        if (this.is(")")) break;
      }
    }
    if (!ok || !this.is(")")) {
      this.pos = save;
      this.restoreRtCaptures(savedRt);
      return null;
    }
    this.next();
    if (!this.is("=>")) {
      this.pos = save;
      this.restoreRtCaptures(savedRt);
      return null;
    }
    this.next();
    const body = this.is("{") ? this.parseBlock() : this.parseExpr();
    return { k: "closure", params, body, line };
  }

  parsePrimary(): Expr {
    const t = this.peek();
    // `rt { ... }` in expression position (let/return/call-arg/operand/
    // last-expression-of-block routes all reach here via parseExpr).
    if (this.isRtAhead()) {
      const { body, srcSpan } = this.captureRtBody();
      return { k: "rtBlock", body, line: t.line, col: t.col, srcSpan };
    }
    // return / break / continue as expressions (match arms etc.)
    if (this.isKw("return")) {
      this.next();
      let value: Expr | null = null;
      if (!this.is(",") && !this.is(")") && !this.is("]") && !this.is("}") && !this.is(";")) {
        value = this.parseExpr();
      }
      return { k: "return", value, line: t.line };
    }
    if (this.isKw("if")) return this.parseIf();
    if (this.isKw("switch") || this.isKw("match")) return this.parseMatch();
    if (this.isKw("while")) {
      this.next();
      if (this.eatKw("let")) {
        const pattern = this.parsePattern();
        this.expect("=");
        const saved = this.structLitAllowed;
        this.structLitAllowed = false;
        const value = this.parseExpr();
        this.structLitAllowed = saved;
        const body = this.parseBlock();
        return { k: "whileLet", pattern, value, body, line: t.line };
      }
      const saved = this.structLitAllowed;
      this.structLitAllowed = false;
      const cond = this.parseExpr();
      this.structLitAllowed = saved;
      const body = this.parseBlock();
      return { k: "while", cond, body, line: t.line };
    }
    if (this.isKw("loop")) {
      this.next();
      return { k: "loop", body: this.parseBlock(), line: t.line };
    }
    if (this.isKw("for")) {
      this.next();
      const pattern = this.parsePattern();
      this.expectKw("in");
      const saved = this.structLitAllowed;
      this.structLitAllowed = false;
      const iter = this.parseExpr();
      this.structLitAllowed = saved;
      const body = this.parseBlock();
      return { k: "for", pattern, iter, body, line: t.line };
    }
    if (this.is("{")) return { k: "block", stmts: this.parseBlock(), line: t.line };
    if (this.is("|")) {
      throw aliasError(
        DIAGNOSTIC_CODES.PIPE_CLOSURE,
        t,
        "Rust closure spelling '|a| body' is a rejected alias; write '(a) => body' instead",
      );
    }
    if (this.is("(")) {
      const closure = this.tryParseClosureParen();
      if (closure) return closure;
      this.next();
      const savedLit = this.structLitAllowed;
      this.structLitAllowed = true;
      if (this.eat(")")) {
        this.structLitAllowed = savedLit;
        return { k: "tuple", elems: [], line: t.line };
      }
      const first = this.parseExpr();
      if (this.eat(",")) {
        const elems = [first];
        while (!this.is(")")) {
          elems.push(this.parseExpr());
          if (!this.eat(",")) break;
        }
        this.expect(")");
        this.structLitAllowed = savedLit;
        return { k: "tuple", elems, line: t.line };
      }
      this.expect(")");
      this.structLitAllowed = savedLit;
      return { k: "paren", expr: first, line: t.line };
    }
    if (this.is("[")) {
      this.next();
      const elems: Expr[] = [];
      while (!this.is("]")) {
        elems.push(this.parseExpr());
        if (!this.eat(",")) break;
      }
      // Array repeat: [elem; len] (single element + ';' + length expression).
      let repeatLen: Expr | null = null;
      if (this.eat(";")) {
        if (elems.length !== 1) {
          throw new ParseError("array repeat '[elem; len]' takes exactly one element", t.line);
        }
        repeatLen = this.parseExpr();
      }
      this.expect("]");
      return { k: "array", elems, repeatLen, line: t.line };
    }
    if (t.t === "num" || t.t === "str" || t.t === "char") {
      this.next();
      return { k: "lit", v: t.v, tokKind: t.t, line: t.line };
    }
    if (t.t === "id") {
      if (t.v === "true" || t.v === "false") {
        this.next();
        return { k: "lit", v: t.v, tokKind: "id", line: t.line };
      }
      const segs = [this.next().v];
      let turbofish: string | null = null;
      while (this.is("::")) {
        if (this.peek(1).v === "<" && segs.length >= 1) {
          this.next();
          turbofish = this.captureGenerics();
          break;
        }
        this.next();
        const seg = this.next();
        if (seg.t !== "id")
          throw new ParseError(`expected path segment after '::', got '${seg.v}'`, seg.line);
        segs.push(seg.v);
      }
      // Macro invocation: name! (...) | name! [...] | name! {...}
      if (this.is("!")) {
        const nxt = this.peek(1).v;
        if (nxt === "(" || nxt === "[" || nxt === "{") {
          this.next();
          const close = nxt === "(" ? ")" : nxt === "[" ? "]" : "}";
          const toks = this.captureBalanced(nxt, close);
          const macroName = segs.join("::");
          return { k: "macro", name: macroName, delims: [nxt, close], tokens: toks, line: t.line };
        }
      }
      // Struct literal (capitalised path or Self), when allowed.
      if (
        this.structLitAllowed &&
        this.is("{") &&
        segs.length > 0 &&
        (isCapitalised(segs[segs.length - 1]!) || segs[segs.length - 1] === "Self")
      ) {
        // Heuristic guard: a following `:`-style field list vs block. Struct-lit
        // fields are `ident` [':' expr] separated by commas; try it speculatively
        // only when the token after '{' is an identifier.
        if (this.peek(1).t === "id" || this.peek(1).v === "}") {
          this.next();
          const fields: { name: string; value: Expr | null; line: number }[] = [];
          while (!this.is("}")) {
            const fTok = this.expectIdent("struct field name");
            let value: Expr | null = null;
            if (this.eat(":")) value = this.parseExpr();
            fields.push({ name: fTok.v, value, line: fTok.line });
            if (!this.eat(",")) break;
          }
          this.expect("}");
          return { k: "structLit", path: segs, fields, line: t.line };
        }
      }
      if (segs.length === 1) return { k: "ident", name: segs[0]!, line: t.line };
      return { k: "path", segs, turbofish, line: t.line };
    }
    throw new ParseError(`unexpected token '${t.v}' in expression`, t.line);
  }

  parseIf(): Expr {
    const start = this.next(); // if
    if (this.eatKw("let")) {
      const pattern = this.parsePattern();
      this.expect("=");
      const saved = this.structLitAllowed;
      this.structLitAllowed = false;
      const value = this.parseExpr();
      this.structLitAllowed = saved;
      const thenBody = this.parseBlock();
      let elseBody: Stmt[] | Expr | null = null;
      if (this.eatKw("else")) {
        elseBody = this.isKw("if") ? this.parseIf() : this.parseBlock();
      }
      return { k: "ifLet", pattern, value, thenBody, elseBody, line: start.line };
    }
    const saved = this.structLitAllowed;
    this.structLitAllowed = false;
    const cond = this.parseExpr();
    this.structLitAllowed = saved;
    const thenBody = this.parseBlock();
    let elseBody: Stmt[] | Expr | null = null;
    if (this.eatKw("else")) {
      elseBody = this.isKw("if") ? this.parseIf() : this.parseBlock();
    }
    return { k: "if", cond, thenBody, elseBody, line: start.line };
  }

  parseMatch(): Expr {
    const start = this.next(); // switch | match
    let scrut: Expr;
    if (this.is("(")) {
      this.next();
      scrut = this.parseExpr();
      this.expect(")");
    } else {
      const saved = this.structLitAllowed;
      this.structLitAllowed = false;
      scrut = this.parseExpr();
      this.structLitAllowed = saved;
    }
    this.expect("{");
    const arms: { pattern: Pattern; guard: Expr | null; body: Expr | Stmt[]; line: number }[] = [];
    while (!this.is("}")) {
      const aStart = this.peek();
      let pattern = this.parsePattern();
      // Or-patterns at arm top level.
      while (this.is("|")) {
        this.next();
        const rhs = this.parsePattern();
        pattern = { k: "tupleOr", elems: [pattern, rhs], line: pattern.line };
      }
      let guard: Expr | null = null;
      if (this.eatKw("if")) guard = this.parseExpr();
      this.expect("=>");
      const body: Expr | Stmt[] = this.is("{") ? this.parseBlock() : this.parseExpr();
      arms.push({ pattern, guard, body, line: aStart.line });
      this.eat(","); // block arms have no comma; the while condition ends the match
    }
    this.expect("}");
    return { k: "match", scrut, arms, line: start.line };
  }

  parsePattern(): Pattern {
    const t = this.peek();
    if (this.isRtAhead()) throw this.rtUnsupported(t);
    if (this.is("&")) {
      this.next();
      const mut = this.eatKw("mut") !== null;
      return { k: "ref", inner: this.parsePattern(), mutable: mut, line: t.line };
    }
    if (this.isKw("ref")) {
      this.next();
      return { k: "ref", inner: this.parsePattern(), mutable: true, line: t.line };
    }
    if (this.isKw("mut")) {
      this.next();
      const inner = this.parsePattern();
      if (inner.k === "ident") return { ...inner, mutable: true };
      throw new ParseError("'mut' pattern must bind a plain name in the spike subset", t.line);
    }
    if (this.is("(")) {
      this.next();
      const elems: Pattern[] = [];
      while (!this.is(")")) {
        elems.push(this.parsePattern());
        if (!this.eat(",")) break;
      }
      this.expect(")");
      if (elems.length === 1) return elems[0]!;
      return { k: "tuple", elems, line: t.line };
    }
    if (this.is("[")) {
      this.next();
      const elems: Pattern[] = [];
      while (!this.is("]")) {
        if (this.is("..")) {
          this.next();
          elems.push({ k: "wildcard", line: t.line });
        } else elems.push(this.parsePattern());
        if (!this.eat(",")) break;
      }
      this.expect("]");
      return { k: "slice", elems, line: t.line };
    }
    if (t.t === "num" || t.t === "str" || t.t === "char" || this.is("-")) {
      let v = this.next().v;
      if (v === "-") v = "-" + this.next().v;
      if (this.is("..") || this.is("..=")) {
        const op = this.next().v;
        let hi = this.next().v;
        if (hi === "-") hi = "-" + this.next().v;
        return { k: "range", lo: v, hi, inclusive: op === "..=", line: t.line };
      }
      return { k: "literal", v, tokKind: t.t, line: t.line };
    }
    if (t.t === "id") {
      if (t.v === "_") {
        this.next();
        return { k: "wildcard", line: t.line };
      }
      const segs = [this.next().v];
      while (this.is("::")) {
        this.next();
        segs.push(this.expectIdent("pattern path segment").v);
      }
      if (this.eat("@")) {
        // `name @ subpattern`: keep the subpattern (binding name recorded by caller rarely).
        return this.parsePattern();
      }
      if (this.is("{")) {
        this.next();
        const fields: { name: string; pattern: Pattern | null; line: number }[] = [];
        while (!this.is("}")) {
          const fTok = this.expectIdent("pattern field");
          let pat: Pattern | null = null;
          if (this.eat(":")) pat = this.parsePattern();
          fields.push({ name: fTok.v, pattern: pat, line: fTok.line });
          if (!this.eat(",")) break;
        }
        this.expect("}");
        return { k: "path", path: segs, args: null, structFields: fields, line: t.line };
      }
      if (this.is("(")) {
        this.next();
        const args: Pattern[] = [];
        while (!this.is(")")) {
          args.push(this.parsePattern());
          if (!this.eat(",")) break;
        }
        this.expect(")");
        return { k: "path", path: segs, args, structFields: null, line: t.line };
      }
      if (segs.length === 1) return { k: "ident", name: segs[0]!, mutable: false, line: t.line };
      return { k: "path", path: segs, args: null, structFields: null, line: t.line };
    }
    throw new ParseError(`unexpected token '${t.v}' in pattern`, t.line);
  }
}

export function joinRaw(toks: Token[]): string {
  let out = "";
  let prev: Token | null = null;
  for (const t of toks) {
    if (out === "") out = t.v;
    else if (t.v === "(" && prev !== null && prev.t === "id") out += t.v;
    else if (
      t.v === "," ||
      t.v === "." ||
      t.v === "::" ||
      t.v === ")" ||
      t.v === "]" ||
      t.v === ">" ||
      t.v === ";" ||
      t.v === ":"
    )
      out += t.v;
    else if (
      out.endsWith("(") ||
      out.endsWith("[") ||
      out.endsWith("<") ||
      out.endsWith("::") ||
      out.endsWith(".")
    )
      out += t.v;
    else out += " " + t.v;
    prev = t;
  }
  return out;
}

export function isCapitalised(s: string): boolean {
  return /^[A-Z]/.test(s);
}

export function parseSource(src: string): FileAst {
  return new Parser(src).parseFile();
}

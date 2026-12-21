// Hand-written recursive-descent / Pratt parser for the Skott spike subset.
import { lex, type Token } from "./lexer.ts";
import type {
  Contract, Expr, FileAst, FnDecl, Item, Param, Pattern, ReceiverKind, Stmt, TypeNode, Variant,
} from "./ast.ts";

export class ParseError extends Error {
  line: number;
  constructor(msg: string, line: number) {
    super(`${msg} (line ${line})`);
    this.line = line;
  }
}

const ASSIGN_OPS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "<<=", ">>="]);

export class Parser {
  toks: Token[];
  pos = 0;
  structLitAllowed = true;

  constructor(src: string) {
    this.toks = lex(src);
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
    return out;
  }

  /** Raw inner text of `<...>` (generics), balancing nested angles. */
  captureGenerics(): string {
    this.expect("<");
    const parts: string[] = [];
    let depth = 1;
    for (;;) {
      const t = this.next();
      if (t.t === "eof") throw new ParseError("unterminated '<'", t.line);
      if (t.v === "<") depth++;
      else if (t.v === ">") {
        depth--;
        if (depth === 0) break;
      } else if (t.v === ">>") {
        // `>>` closing two levels: split it.
        depth -= 2;
        parts.push(">>");
        if (depth <= 0) break;
        continue;
      }
      parts.push(joinRaw([t]));
    }
    return parts.join(" ").trim();
  }

  parseFile(): FileAst {
    const items: Item[] = [];
    while (!this.atEof()) {
      const item = this.parseItem(false);
      if (item) items.push(item);
    }
    return { items };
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

  parseItem(inTrait: boolean): Item | null {
    const start = this.peek();
    const { attrs, inner } = this.parseAttrs();
    if (inner !== null) return { k: "innerAttr", text: inner, line: start.line };

    let isPub = false;
    if (this.eatKw("pub")) isPub = true;

    // namespace X;  (file-scoped: recorded, emits nothing) | namespace X { ... }
    if (this.isKw("namespace")) {
      this.next();
      const name = this.expectIdent("namespace name");
      if (this.eat(";")) {
        return { k: "mod", attrs, isPub, name: name.v, items: null, line: start.line };
      }
      this.expect("{");
      const items = this.parseItemList();
      this.expect("}");
      return { k: "mod", attrs, isPub, name: name.v, items, line: start.line };
    }
    if (this.isKw("mod")) {
      this.next();
      const name = this.expectIdent("module name");
      if (this.eat(";")) return { k: "mod", attrs, isPub, name: name.v, items: null, line: start.line };
      this.expect("{");
      const items = this.parseItemList();
      this.expect("}");
      return { k: "mod", attrs, isPub, name: name.v, items, line: start.line };
    }
    if (this.isKw("using") || this.isKw("use")) {
      this.next();
      const text = this.parseUsePath();
      this.expect(";");
      return { k: "use", text, line: start.line };
    }
    if (this.isKw("record") || this.isKw("struct")) {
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
    throw new ParseError(`unsupported top-level construct starting with '${this.peek().v}'`, start.line);
  }

  fnAhead(): boolean {
    let i = this.pos;
    while (i < this.toks.length) {
      const v = this.toks[i]!.v;
      if (v === "fn") return true;
      if (v === "total" || v === "partial" || v === "static" || v === "mut" || v === "own" || v === "async") { i++; continue; }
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
      return { k: "record", attrs, isPub, name: name.v, generics, fields: null, tupleFields: fields, line };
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
      const variant: Variant = { name: vname.v, kind: "unit", fields: [], structFields: [], line: vLine };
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
        if (this.is("+")) { this.next(); parts.push("+"); continue; }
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

  parseImpl(line: number): Item {
    const generics = this.is("<") ? this.captureGenerics() : null;
    const head = this.parseType();
    let traitPath: TypeNode | null = null;
    let selfTy = head;
    if (this.eatKw("for")) {
      traitPath = head;
      selfTy = this.parseType();
    }
    this.expect("{");
    const items: Item[] = [];
    while (!this.is("}")) {
      const it = this.parseItem(true);
      if (it) items.push(it);
    }
    this.expect("}");
    return { k: "impl", generics, head: selfTy, traitPath, items, line };
  }
  tryParseFn(attrs: string[], isPub: boolean, inMethodCtx: boolean): FnDecl | null {
    const start = this.peek();
    let isTotal = false;
    let sawModifier = false;
    let modReceiver: ReceiverKind | null = null;
    // Modifiers: total | partial | static | mut | own (any order, before `fn`).
    for (;;) {
      if (this.isKw("total")) { this.next(); isTotal = true; sawModifier = true; continue; }
      if (this.isKw("partial")) { this.next(); sawModifier = true; continue; }
      if (this.isKw("static")) { this.next(); modReceiver = "none"; sawModifier = true; continue; }
      if (this.isKw("mut")) { this.next(); modReceiver = "mut"; sawModifier = true; continue; }
      if (this.isKw("own")) { this.next(); modReceiver = "owned"; sawModifier = true; continue; }
      if (this.isKw("async")) { this.next(); sawModifier = true; continue; }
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
    if (this.is("->")) { this.next(); ret = this.parseType(); }
    else if (this.eat(":")) { ret = this.parseType(); }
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
        const saved = this.structLitAllowed;
        this.structLitAllowed = false;
        const expr = this.parseExpr();
        this.structLitAllowed = saved;
        this.expect(";");
        contracts.push({ kind, name: cname, expr, line: kw.line });
        continue;
      }
      break;
    }
    let body: Stmt[] | null = null;
    if (this.is("{")) body = this.parseBlock();
    else this.expect(";");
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
      k: "fn", attrs, isPub, isTotal, name: name.v, generics, params,
      receiver, receiverLifetime, ret, contracts, body, line: start.line,
    };
  }

  parseParam(): Param {
    const start = this.peek();
    let lifetime: string | null = null;
    let borrowMut: boolean | null = null; // null = no borrow keyword
    let mutable = false;
    // Borrow prefixes: in | ref | & [mut] [&'a], optional lifetime.
    if (this.isKw("in")) { this.next(); borrowMut = false; }
    else if (this.isKw("ref")) { this.next(); borrowMut = true; }
    else if (this.is("&")) {
      this.next();
      borrowMut = this.eatKw("mut") !== null;
    }
    if (borrowMut !== null && this.peek().t === "life") lifetime = this.next().v;
    else if (this.peek().t === "life" && borrowMut !== null) lifetime = this.next().v;
    if (this.eatKw("mut")) mutable = true;
    const nameTok = this.expectIdent("parameter name");
    const isThis = nameTok.v === "this" || nameTok.v === "self";
    if (isThis) {
      const receiver: ReceiverKind = borrowMut === null ? "owned" : borrowMut ? "mut" : "shared";
      return { name: "this", ty: null, isReceiver: true, receiver, lifetime, mutable, line: start.line };
    }
    // Rust-style `&self` / `&mut self` already handled above via nameTok check.
    this.expect(":");
    let ty = this.parseType();
    if (borrowMut !== null) {
      ty = { k: "borrow", mut: borrowMut, lifetime, inner: ty, line: start.line };
    }
    return { name: nameTok.v, ty, isReceiver: false, receiver: "none", lifetime: null, mutable, line: start.line };
  }

  parseType(): TypeNode {
    const start = this.peek();
    // Borrow prefixes, possibly stacked (e.g. in 'a T, ref Vec<in T> handled at inner level).
    let borrow: { mut: boolean; lifetime: string | null } | null = null;
    if (this.isKw("in")) { this.next(); borrow = { mut: false, lifetime: null }; }
    else if (this.isKw("ref")) { this.next(); borrow = { mut: true, lifetime: null }; }
    else if (this.is("&")) {
      this.next();
      borrow = { mut: this.eatKw("mut") !== null, lifetime: null };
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
      if (this.eat(";")) len = this.expectIdent("array length").v;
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
        if (this.is(">>")) { this.toks[this.pos] = { ...this.peek(), v: ">" }; }
        else this.expect(">");
      }
      base = { k: "named", path, args, line: start.line };
    }
    if (borrow) return { k: "borrow", mut: borrow.mut, lifetime: borrow.lifetime, inner: base, line: start.line };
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
    if (this.is(";")) { this.next(); return { k: "empty", line: start.line }; }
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
        // break/continue with a value expression is outside the spike subset.
        throw new ParseError("'break <value>' is outside the Skott spike subset", kw.line);
      }
      this.expect(";");
      return kw.v === "break" ? { k: "break", label, line: start.line } : { k: "continue", label, line: start.line };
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
      case "..": case "..=" : return 2;
      case "||": return 3;
      case "&&": return 4;
      case "|": return 5;
      case "^": return 6;
      case "&": return 7;
      case "==": case "!=": return 8;
      case "<": case ">": case "<=": case ">=": return 9;
      case "<<": case ">>": return 10;
      case "+": case "-": return 11;
      case "*": case "/": case "%": return 12;
      case "as": return 13;
      default: return -1;
    }
  }

  parseRange(): Expr {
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
        this.next();
        const nameTok = this.next();
        if (nameTok.t !== "id" && nameTok.t !== "num") {
          throw new ParseError(`expected field/method name after '.', got '${nameTok.v}'`, nameTok.line);
        }
        let turbofish: string | null = null;
        if (this.is("::") && this.peek(1).v === "<") {
          this.next();
          turbofish = this.captureGenerics();
        } else if (this.is("<")) {
          // Skott turbofish without `::`: .Collect<String>() -- speculative,
          // only kept when a call argument list follows the generics.
          const save = this.pos;
          try {
            const tf = this.captureGenerics();
            if (this.is("(")) turbofish = tf;
            else this.pos = save;
          } catch {
            this.pos = save;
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
          expr = { k: "methodCall", obj: expr, name: nameTok.v, turbofish, args, line: nameTok.line };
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
    const line = this.peek().line;
    this.next(); // (
    const params: { name: string; pattern: Pattern }[] = [];
    let ok = true;
    if (!this.is(")")) {
      for (;;) {
        if (this.peek().t !== "id") { ok = false; break; }
        const nm = this.next().v;
        const pat: Pattern = { k: "ident", name: nm, mutable: false, line };
        params.push({ name: nm, pattern: pat });
        if (!this.eat(",")) break;
        if (this.is(")")) break;
      }
    }
    if (!ok || !this.is(")")) { this.pos = save; return null; }
    this.next();
    if (!this.is("=>")) { this.pos = save; return null; }
    this.next();
    const body = this.is("{") ? this.parseBlock() : this.parseExpr();
    return { k: "closure", params, body, line };
  }

  parsePrimary(): Expr {
    const t = this.peek();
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
      // Rust-style closure |a, b| body
      this.next();
      const params: { name: string; pattern: Pattern }[] = [];
      while (!this.is("|")) {
        const nm = this.expectIdent("closure parameter");
        params.push({ name: nm.v, pattern: { k: "ident", name: nm.v, mutable: false, line: nm.line } });
        if (!this.eat(",")) break;
      }
      this.expect("|");
      const body = this.is("{") ? this.parseBlock() : this.parseExpr();
      return { k: "closure", params, body, line: t.line };
    }
    if (this.is("(")) {
      const closure = this.tryParseClosureParen();
      if (closure) return closure;
      this.next();
      const savedLit = this.structLitAllowed;
      this.structLitAllowed = true;
      if (this.eat(")")) { this.structLitAllowed = savedLit; return { k: "tuple", elems: [], line: t.line }; }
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
      this.expect("]");
      return { k: "array", elems, line: t.line };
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
        if (seg.t !== "id") throw new ParseError(`expected path segment after '::', got '${seg.v}'`, seg.line);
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
      if (this.structLitAllowed && this.is("{") && segs.length > 0 && (isCapitalised(segs[segs.length - 1]!) || segs[segs.length - 1] === "Self")) {
        // Heuristic guard: a following `:`-style field list vs block. Struct-lit
        // fields are `ident` [':' expr] separated by commas; try it speculatively
        // only when the token after '{' is an identifier.
        if (this.peek(1).t === "id") {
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
        if (this.is("..")) { this.next(); elems.push({ k: "wildcard", line: t.line }); }
        else elems.push(this.parsePattern());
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
      if (t.v === "_") { this.next(); return { k: "wildcard", line: t.line }; }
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
    else if (t.v === "," || t.v === "." || t.v === "::" || t.v === ")" || t.v === "]" || t.v === ">" || t.v === ";" || t.v === ":") out += t.v;
    else if (out.endsWith("(") || out.endsWith("[") || out.endsWith("<") || out.endsWith("::") || out.endsWith(".")) out += t.v;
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

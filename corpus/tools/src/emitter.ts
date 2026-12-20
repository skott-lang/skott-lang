// AST -> .rt emitter for the Skott spike. Also produces the line map
// (.rt line -> .skott line) the brief asks for.
import type { Expr, FileAst, FnDecl, Item, Param, Pattern, Stmt, TypeNode } from "./ast.ts";
import { joinRaw } from "./parser.ts";

export function snake(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (/[A-Z]/.test(ch)) {
      const prev = name[i - 1] ?? "";
      const next = name[i + 1] ?? "";
      if (i > 0 && (/[a-z0-9]/.test(prev) || (/[A-Z]/.test(prev) && /[a-z]/.test(next)))) out += "_";
      out += ch.toLowerCase();
    } else out += ch;
  }
  return out;
}

function isAllCaps(s: string): boolean {
  return s.length > 1 && /^[A-Z0-9_]+$/.test(s);
}
function capitalised(s: string): boolean {
  return /^[A-Z]/.test(s);
}

/** Field/method name mapping: PascalCase -> snake_case, others unchanged. */
export function fieldName(name: string): string {
  if (/^[0-9]+$/.test(name)) return name;
  if (capitalised(name) && !isAllCaps(name)) return snake(name);
  return name;
}

interface Chunk { text: string; src: number }

const STD_ENUMS: Record<string, string[]> = {
  Option: ["Some", "None"],
  Result: ["Ok", "Err"],
  Ordering: ["Less", "Greater", "Equal"],
};

class Emitter {
  enumVariants = new Map<string, Set<string>>();
  typeNames = new Set<string>();

  collect(items: Item[]): void {
    for (const it of items) {
      if (it.k === "enum") {
        this.typeNames.add(it.name);
        this.enumVariants.set(it.name, new Set(it.variants.map((v) => v.name)));
      } else if (it.k === "record") {
        this.typeNames.add(it.name);
      } else if (it.k === "mod" && it.items) {
        this.collect(it.items);
      } else if (it.k === "impl" || it.k === "trait") {
        this.collect(it.items);
      }
    }
  }

  isEnumType(name: string): boolean {
    return this.enumVariants.has(name) || name in STD_ENUMS;
  }

  emitFile(ast: FileAst): Chunk[] {
    this.collect(ast.items);
    return this.items(ast.items, 0);
  }

  ind(n: number): string {
    return "    ".repeat(n);
  }

  items(list: Item[], ind: number): Chunk[] {
    const out: Chunk[] = [];
    for (const it of list) out.push(...this.item(it, ind));
    return out;
  }

  attrs(attrs: string[], ind: number, src: number): Chunk[] {
    return attrs.map((a) => ({ text: this.ind(ind) + a, src }));
  }

  item(it: Item, ind: number): Chunk[] {
    const pad = this.ind(ind);
    switch (it.k) {
      case "innerAttr":
        return [{ text: pad + it.text, src: it.line }];
      case "use": {
        const segs = it.text.split("::");
        // Only the leading segment is a module namespace (Todo -> todo);
        // later segments are type/function names and are preserved.
        const head = segs.map((s, i) => (i === 0 && capitalised(s) && !isAllCaps(s) ? snake(s) : s));
        return [{ text: `${pad}use ${head.join("::")};`, src: it.line }];
      }
      case "mod": {
        if (it.items === null) {
          return [{ text: `${pad}// namespace ${it.name}; (file-scoped; dropped by the spike emitter)`, src: it.line }];
        }
        const out = this.attrs(it.attrs, ind, it.line);
        out.push({ text: `${pad}${it.isPub ? "pub " : ""}mod ${snake(it.name)} {`, src: it.line });
        out.push(...this.items(it.items, ind + 1));
        out.push({ text: pad + "}", src: it.line });
        return out;
      }
      case "record": {
        const out = this.attrs(it.attrs, ind, it.line);
        const pub = it.isPub ? "pub " : "";
        const gen = it.generics ? `<${it.generics}>` : "";
        if (it.tupleFields) {
          out.push({ text: `${pad}${pub}struct ${it.name}${gen}(${it.tupleFields.map((f) => this.typeStr(f)).join(", ")});`, src: it.line });
          return out;
        }
        out.push({ text: `${pad}${pub}struct ${it.name}${gen} {`, src: it.line });
        for (const f of it.fields ?? []) {
          out.push({ text: `${pad}    ${fieldName(f.name)}: ${this.typeStr(f.ty)},`, src: f.line });
        }
        out.push({ text: pad + "}", src: it.line });
        return out;
      }
      case "enum": {
        const out = this.attrs(it.attrs, ind, it.line);
        const pub = it.isPub ? "pub " : "";
        const gen = it.generics ? `<${it.generics}>` : "";
        out.push({ text: `${pad}${pub}enum ${it.name}${gen} {`, src: it.line });
        for (const v of it.variants) {
          let s = v.name;
          if (v.kind === "tuple") s += `(${v.fields.map((f) => this.typeStr(f)).join(", ")})`;
          else if (v.kind === "struct") {
            s += " { " + v.structFields.map((f) => `${fieldName(f.name)}: ${this.typeStr(f.ty)}`).join(", ") + " }";
          }
          out.push({ text: `${pad}    ${s},`, src: v.line });
        }
        out.push({ text: pad + "}", src: it.line });
        return out;
      }
      case "trait": {
        const out = this.attrs(it.attrs, ind, it.line);
        const pub = it.isPub ? "pub " : "";
        const gen = it.generics ? `<${it.generics}>` : "";
        const sup = it.supers ? `: ${it.supers}` : "";
        out.push({ text: `${pad}${pub}trait ${it.name}${gen}${sup} {`, src: it.line });
        out.push(...this.items(it.items, ind + 1));
        out.push({ text: pad + "}", src: it.line });
        return out;
      }
      case "impl": {
        const out: Chunk[] = [];
        const gen = it.generics ? `<${it.generics}>` : "";
        const head = it.traitPath
          ? `${this.typeStr(it.traitPath)} for ${this.typeStr(it.head)}`
          : this.typeStr(it.head);
        out.push({ text: `${pad}impl${gen} ${head} {`, src: it.line });
        out.push(...this.items(it.items, ind + 1));
        out.push({ text: pad + "}", src: it.line });
        return out;
      }
      case "assocType":
        return [{ text: `${pad}type ${it.name} = ${this.typeStr(it.ty)};`, src: it.line }];
      case "const": {
        const out = this.attrs(it.attrs, ind, it.line);
        const pub = it.isPub ? "pub " : "";
        const ty = it.ty ? `: ${this.typeStr(it.ty)}` : "";
        out.push({ text: `${pad}${pub}const ${it.name}${ty} = ${this.exprStr(it.value, ind)};`, src: it.line });
        return out;
      }
      case "fn":
        return this.fn(it, ind);
    }
  }

  receiverStr(fn: FnDecl): string {
    if (fn.receiver === null || fn.receiver === "none") return "";
    const life = fn.receiverLifetime ? fn.receiverLifetime + " " : "";
    if (fn.receiver === "shared") return `&${life}self`;
    if (fn.receiver === "mut") return `&${life}mut self`;
    return "self";
  }

  paramStr(p: Param): string {
    return `${p.mutable ? "mut " : ""}${p.name}: ${this.typeStr(p.ty as TypeNode)}`;
  }

  fn(fn: FnDecl, ind: number): Chunk[] {
    const out: Chunk[] = [];
    const pad = this.ind(ind);
    out.push(...this.attrs(fn.attrs, ind, fn.line));
    if (fn.isTotal) out.push({ text: pad + "#[total]", src: fn.line });
    const pub = fn.isPub ? "pub " : "";
    const gen = fn.generics ? `<${fn.generics}>` : "";
    const params: string[] = [];
    const recv = this.receiverStr(fn);
    if (recv) params.push(recv);
    for (const p of fn.params) params.push(this.paramStr(p));
    const ret = fn.ret ? ` -> ${this.typeStr(fn.ret)}` : "";
    out.push({ text: `${pad}${pub}fn ${snake(fn.name)}${gen}(${params.join(", ")})${ret}`, src: fn.line });
    for (const c of fn.contracts) {
      const name = c.name ? ` ${c.name}` : "";
      out.push({ text: `${pad}    ${c.kind}${name} { ${this.exprStr(c.expr, ind + 1, true)} }`, src: c.line });
    }
    if (fn.body === null) {
      out[out.length - 1].text += ";";
      return out;
    }
    out[out.length - 1].text += " {";
    out.push(...this.stmts(fn.body, ind + 1));
    out.push({ text: pad + "}", src: fn.line });
    return out;
  }

  stmts(list: Stmt[], ind: number): Chunk[] {
    const out: Chunk[] = [];
    for (const s of list) out.push(...this.stmt(s, ind));
    return out;
  }

  blockChunks(body: Stmt[], ind: number): string {
    // Returns a multi-line block body (without braces) at absolute indent `ind`.
    const chunks = this.stmts(body, ind);
    return chunks.map((c) => c.text).join("\n");
  }

  stmt(s: Stmt, ind: number): Chunk[] {
    const pad = this.ind(ind);
    switch (s.k) {
      case "empty":
        return [{ text: pad + ";", src: s.line }];
      case "let": {
        let head = `${pad}let ${s.mutable ? "mut " : ""}${this.patternStr(s.pattern)}`;
        if (s.ty) head += `: ${this.typeStr(s.ty)}`;
        if (s.value) head += ` = ${this.exprStr(s.value, ind)}`;
        if (s.elseBody) {
          head += ` else {\n${this.blockChunks(s.elseBody, ind + 1)}\n${pad}}`;
        }
        head += ";";
        return [{ text: head, src: s.line }];
      }
      case "return":
        return [{ text: `${pad}return${s.value ? " " + this.exprStr(s.value, ind) : ""};`, src: s.line }];
      case "break":
        return [{ text: `${pad}break${s.label ? " " + s.label : ""};`, src: s.line }];
      case "continue":
        return [{ text: `${pad}continue${s.label ? " " + s.label : ""};`, src: s.line }];
      case "expr": {
        let text = pad + this.exprStr(s.expr, ind);
        if (s.semi && !blockLike(s.expr)) text += ";";
        return [{ text, src: s.line }];
      }
    }
  }

  typeStr(t: TypeNode): string {
    switch (t.k) {
      case "named": {
        const args = t.args.length ? `<${t.args.map((a) => this.typeStr(a)).join(", ")}>` : "";
        return t.path.join("::") + args;
      }
      case "borrow": {
        const life = t.lifetime ? t.lifetime + " " : "";
        return `&${life}${t.mut ? "mut " : ""}${this.typeStr(t.inner)}`;
      }
      case "tuple":
        return `(${t.elems.map((e) => this.typeStr(e)).join(", ")})`;
      case "array":
        return `[${this.typeStr(t.inner)}${t.len !== null ? "; " + t.len : ""}]`;
      case "dyn":
        return `dyn ${this.typeStr(t.inner)}`;
      case "lifetime":
        return t.v;
      case "num":
        return t.v;
    }
  }

  patternStr(p: Pattern): string {
    switch (p.k) {
      case "ident": {
        const stdVariants = Object.values(STD_ENUMS).flat();
        const name = capitalised(p.name) && !isAllCaps(p.name) && !this.typeNames.has(p.name) && !stdVariants.includes(p.name) ? snake(p.name) : p.name;
        return `${p.mutable ? "mut " : ""}${name}`;
      }
      case "wildcard":
        return "_";
      case "literal":
        return p.v;
      case "range":
        return `${p.lo}..${p.inclusive ? "=" : ""}${p.hi}`;
      case "tuple":
        return `(${p.elems.map((e) => this.patternStr(e)).join(", ")})`;
      case "slice":
        return `[${p.elems.map((e) => this.patternStr(e)).join(", ")}]`;
      case "ref":
        return `&${p.mutable ? "mut " : ""}${this.patternStr(p.inner)}`;
      case "tupleOr":
        return p.elems.map((e) => this.patternStr(e)).join(" | ");
      case "path": {
        let s = p.path.join("::");
        if (p.args) s += `(${p.args.map((a) => this.patternStr(a)).join(", ")})`;
        if (p.structFields) {
          s += " { " + p.structFields.map((f) => (f.pattern ? `${fieldName(f.name)}: ${this.patternStr(f.pattern)}` : fieldName(f.name))).join(", ") + " }";
        }
        return s;
      }
    }
  }

  pathStr(segs: string[]): string {
    return segs.map((seg, i) => {
      if (i === 0) return seg === "this" ? "self" : seg;
      const parent = segs[i - 1];
      if (parent === "Self") return seg;
      if (this.isEnumType(parent)) return seg;
      if (!capitalised(seg) || isAllCaps(seg)) return seg;
      // `Type::Method` (second segment) is a function: snake_case it.
      // Deeper segments are usually types (`std::cmp::Reverse` stays), except
      // under `std::mem`, whose members are functions (`mem::Replace`).
      if (i === 1) return snake(seg);
      if (parent === "mem") return snake(seg);
      return seg;
    }).join("::");
  }

  calleeStr(e: Expr, ind: number): string {
    if (e.k === "ident") {
      if (e.name === "this") return "self";
      const stdVariants = Object.values(STD_ENUMS).flat();
      if (capitalised(e.name) && !isAllCaps(e.name) && !this.typeNames.has(e.name) && e.name !== "Self" && !stdVariants.includes(e.name)) return snake(e.name);
      return e.name;
    }
    if (e.k === "path") {
      let s = this.pathStr(e.segs);
      if (e.turbofish) s += `::<${e.turbofish}>`;
      return s;
    }
    return this.exprStr(e, ind);
  }

  macroStr(e: Extract<Expr, { k: "macro" }>): string {
    const toks = e.tokens.map((tok, i, arr) => {
      if (tok.t !== "id") return tok.v;
      const prev = arr[i - 1];
      const next = arr[i + 1];
      if (tok.v === "this") return "self";
      if (tok.v === "in" && prev?.v !== "." && prev?.v !== "::") return "&";
      if (tok.v === "ref" && prev?.v !== "." && prev?.v !== "::") return "&mut";
      if (prev?.v === ".") return fieldName(tok.v);
      if (prev?.v === "::" && next?.v === "(") {
        const parent = arr[i - 2]?.v ?? "";
        if (parent && !this.isEnumType(parent)) return capitalised(tok.v) && !isAllCaps(tok.v) ? snake(tok.v) : tok.v;
        return tok.v;
      }
      if (prev?.v === "::") return tok.v;
      if (next?.v === "::") return tok.v;
      if (next?.v === "(") {
        if (this.typeNames.has(tok.v) || this.isEnumType(tok.v) || tok.v === "Self") return tok.v;
        return capitalised(tok.v) && !isAllCaps(tok.v) ? snake(tok.v) : tok.v;
      }
      if (next?.v === ":") return fieldName(tok.v);
      if ((next?.v === "," || next?.v === "}" || next?.v === ")") && capitalised(tok.v) && !this.typeNames.has(tok.v) && !isAllCaps(tok.v)) {
        return snake(tok.v);
      }
      return tok.v;
    });
    const joined = joinRaw(toks.map((v, i) => ({ t: e.tokens[i].t as never, v, line: e.tokens[i].line })));
    const name = e.name;
    return `${name}!${e.delims[0]}${joined}${e.delims[1]}`;
  }

  exprStr(e: Expr, ind: number, spec = false): string {
    const pad = this.ind(ind);
    switch (e.k) {
      case "lit":
        return e.v;
      case "ident": {
        if (e.name === "this") return "self";
        // A bare capitalised identifier in expression position is a free
        // function reference (e.g. `.Map(Normalize)`): snake_case it, unless
        // it names a type or a std enum variant.
        const stdVariants = Object.values(STD_ENUMS).flat();
        if (capitalised(e.name) && !isAllCaps(e.name) && !this.typeNames.has(e.name) && e.name !== "Self" && !stdVariants.includes(e.name)) {
          return snake(e.name);
        }
        return e.name;
      }
      case "path": {
        let s = this.pathStr(e.segs);
        if (e.turbofish) s += `::<${e.turbofish}>`;
        return s;
      }
      case "paren":
        return `(${this.exprStr(e.expr, ind, spec)})`;
      case "binary": {
        let op = e.op;
        if (spec) {
          // Rattle/AnTT: ≡ eq, ≢ ne, × and, ⊎ or, ≤, ≥. (∨ is not the /
          // operator AnTT clauses use for or; × is conjunction.)
          op = { "==": "≡", "!=": "≢", "&&": "×", "||": "⊎", "<=": "≤", ">=": "≥" }[op] ?? op;
        }
        return `${this.exprStr(e.left, ind, spec)} ${op} ${this.exprStr(e.right, ind, spec)}`;
      }
      case "unary": {
        const inner = this.exprStr(e.expr, ind, spec);
        if (e.op === "&mut") return `&mut ${inner}`;
        return `${e.op}${inner}`;
      }
      case "cast":
        return `${this.exprStr(e.expr, ind, spec)} as ${this.typeStr(e.ty)}`;
      case "call": {
        if (spec && e.callee.k === "ident" && e.args.length === 1 && ["old", "new", "now"].includes(e.callee.name)) {
          // Readable contract views: old(x)/new(x)/now(x) mean the Rattle
          // views x.old / x.new / x.now (&mut: old/new; &: now).
          return `${this.exprStr(e.args[0], ind, true)}.${e.callee.name}`;
        }
        if (spec) {
          // AnTT application is juxtaposition: f(a, b) lowers to `f a b`
          // (binary args keep parens so precedence survives).
          const args = e.args.map((a) => { const s = this.exprStr(a, ind, true); return a.k === "binary" ? `(${s})` : s; });
          return `${this.calleeStr(e.callee, ind)}${args.length ? " " + args.join(" ") : ""}`;
        }
        return `${this.calleeStr(e.callee, ind)}(${e.args.map((a) => this.exprStr(a, ind, spec)).join(", ")})`;
      }
      case "methodCall": {
        const tf = e.turbofish ? `::<${e.turbofish}>` : "";
        if (spec) {
          // specs.X(a)/types.X(a) spellings lower to AnTT application
          // `specs.X a` (see call case).
          const args = e.args.map((a) => { const s = this.exprStr(a, ind, true); return a.k === "binary" ? `(${s})` : s; });
          return `${this.exprStr(e.obj, ind, true)}.${fieldName(e.name)}${tf}${args.length ? " " + args.join(" ") : ""}`;
        }
        return `${this.exprStr(e.obj, ind, spec)}.${fieldName(e.name)}${tf}(${e.args.map((a) => this.exprStr(a, ind, spec)).join(", ")})`;
      }
      case "field":
        return `${this.exprStr(e.obj, ind, spec)}.${fieldName(e.name)}`;
      case "index":
        return `${this.exprStr(e.obj, ind, spec)}[${this.exprStr(e.idx, ind, spec)}]`;
      case "try":
        return `${this.exprStr(e.expr, ind, spec)}?`;
      case "tuple":
        return `(${e.elems.map((x) => this.exprStr(x, ind, spec)).join(", ")})`;
      case "array":
        return `[${e.elems.map((x) => this.exprStr(x, ind, spec)).join(", ")}]`;
      case "range":
        return `${e.lo ? this.exprStr(e.lo, ind, spec) : ""}..${e.inclusive ? "=" : ""}${e.hi ? this.exprStr(e.hi, ind, spec) : ""}`;
      case "structLit": {
        const fields = e.fields.map((f) => (f.value ? `${fieldName(f.name)}: ${this.exprStr(f.value, ind, spec)}` : fieldName(f.name))).join(", ");
        return `${e.path.join("::")} { ${fields} }`;
      }
      case "macro":
        return this.macroStr(e);
      case "block":
        return `{\n${this.blockChunks(e.stmts, ind + 1)}\n${pad}}`;
      case "if": {
        let s = `if ${this.exprStr(e.cond, ind, spec)} {\n${this.blockChunks(e.thenBody, ind + 1)}\n${pad}}`;
        if (e.elseBody) {
          s += Array.isArray(e.elseBody)
            ? ` else {\n${this.blockChunks(e.elseBody, ind + 1)}\n${pad}}`
            : ` else ${this.exprStr(e.elseBody, ind, spec)}`;
        }
        return s;
      }
      case "ifLet": {
        let s = `if let ${this.patternStr(e.pattern)} = ${this.exprStr(e.value, ind, spec)} {\n${this.blockChunks(e.thenBody, ind + 1)}\n${pad}}`;
        if (e.elseBody) {
          s += Array.isArray(e.elseBody)
            ? ` else {\n${this.blockChunks(e.elseBody, ind + 1)}\n${pad}}`
            : ` else ${this.exprStr(e.elseBody, ind, spec)}`;
        }
        return s;
      }
      case "while":
        return `while ${this.exprStr(e.cond, ind, spec)} {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
      case "whileLet":
        return `while let ${this.patternStr(e.pattern)} = ${this.exprStr(e.value, ind, spec)} {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
      case "loop":
        return `loop {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
      case "for":
        return `for ${this.patternStr(e.pattern)} in ${this.exprStr(e.iter, ind, spec)} {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
      case "match": {
        const armPad = this.ind(ind + 1);
        const lines = e.arms.map((arm) => {
          const guard = arm.guard ? ` if ${this.exprStr(arm.guard, ind + 1, spec)}` : "";
          const isBlock = Array.isArray(arm.body);
          const body = isBlock
            ? `{\n${this.blockChunks(arm.body as Stmt[], ind + 2)}\n${armPad}}`
            : this.exprStr(arm.body as Expr, ind + 1, spec);
          // Block arms take no trailing comma (matching the originals' style);
          // expression arms always get one (the golden normaliser drops a
          // trailing comma before the closing brace).
          return `${armPad}${this.patternStr(arm.pattern)}${guard} => ${body}${isBlock ? "" : ","}`;
        });
        return `match ${this.exprStr(e.scrut, ind, spec)} {\n${lines.join("\n")}\n${pad}}`;
      }
      case "closure": {
        const params = e.params.map((p) => this.patternStr(p.pattern)).join(", ");
        const body = Array.isArray(e.body)
          ? `{\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`
          : this.exprStr(e.body, ind, spec);
        return `|${params}| ${body}`;
      }
      case "return":
        return `return${e.value ? " " + this.exprStr(e.value, ind, spec) : ""}`;
    }
  }
}

export function blockLike(e: Expr): boolean {
  return ["if", "ifLet", "while", "whileLet", "loop", "for", "match", "block"].includes(e.k);
}

export interface TranspileResult {
  code: string;
  lineMap: Record<number, number>;
}

export function emit(ast: FileAst): TranspileResult {
  const chunks = new Emitter().emitFile(ast);
  const lines: string[] = [];
  const lineMap: Record<number, number> = {};
  for (const c of chunks) {
    for (const part of c.text.split("\n")) {
      lines.push(part);
      lineMap[lines.length] = c.src;
    }
  }
  return { code: lines.join("\n") + "\n", lineMap };
}

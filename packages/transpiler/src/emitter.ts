// AST -> .rt emitter for the Skott spike. Also produces the line map
// (.rt line -> .skott line) the brief asks for.
import type { Expr, FileAst, FnDecl, Item, Param, Pattern, Stmt, TypeNode } from "./ast.ts";
import { joinRaw } from "./parser.ts";
import { lex } from "./lexer.ts";
import { DIAGNOSTIC_CODES } from "./diagnostics.ts";

export function snake(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name[i]!;
    if (/[A-Z]/.test(ch)) {
      const prev = name[i - 1] ?? "";
      const next = name[i + 1] ?? "";
      if (i > 0 && (/[a-z0-9]/.test(prev) || (/[A-Z]/.test(prev) && /[a-z]/.test(next))))
        out += "_";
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

export interface SourceSpan {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

/** Token-range segment (SourceMap v1 shape, mirrored locally: zero runtime deps). */
export interface EmitSegment {
  genLine: number;
  genCol: number;
  genEndLine: number;
  genEndCol: number;
  srcLine: number;
  srcCol: number;
  srcEndLine: number;
  srcEndCol: number;
  name?: string | undefined;
}

export interface EmitContractLink {
  id: string;
  kind: "requires" | "ensures" | "invariant" | "decreases";
  srcSpan: SourceSpan;
  genSpan: SourceSpan;
}

interface Chunk {
  text: string;
  src: number;
  /** Set on the chunk that emits a contract clause (SourceMap v1 links). */
  contract?:
    | {
        kind: "requires" | "ensures";
        srcSpan: SourceSpan;
      }
    | undefined;
  /** Verbatim `rt { ... }` chunk (E02-S04 AC2): exactly ONE segment. */
  rtSpan?: SourceSpan | undefined;
}

/** Non-fatal emitter warning (E02-S04 AC4 macro format-string capture). */
export interface EmitWarning {
  code: string;
  message: string;
  line: number;
  col: number;
  endCol: number;
}

/** Raised when a source contract has no emitted link (AC4, SKOTT-T900). */
export class ContractDroppedError extends Error {
  readonly code = DIAGNOSTIC_CODES.CONTRACT_DROPPED;
  constructor(msg: string) {
    super(`${DIAGNOSTIC_CODES.CONTRACT_DROPPED}: ${msg}`);
    this.name = "ContractDroppedError";
  }
}

/** Count every `requires`/`ensures` clause in the AST (recursive). */
export function countContracts(ast: FileAst): number {
  let n = 0;
  const visit = (items: readonly Item[]): void => {
    for (const it of items) {
      if (it.k === "fn") n += it.contracts.length;
      if (it.k === "trait" || it.k === "impl") visit(it.items);
      if (it.k === "mod" && it.items !== null) visit(it.items);
    }
  };
  visit(ast.items);
  return n;
}

function spanSlice(lines: readonly string[], span: SourceSpan): string {
  const slice = (line: number, from: number, to: number): string =>
    (lines[line - 1] ?? "").slice(Math.max(0, from - 1), Math.max(0, to - 1));
  if (span.startLine === span.endLine) return slice(span.startLine, span.startCol, span.endCol);
  const parts: string[] = [slice(span.startLine, span.startCol, Number.MAX_SAFE_INTEGER)];
  for (let line = span.startLine + 1; line < span.endLine; line++)
    parts.push(slice(line, 1, Number.MAX_SAFE_INTEGER));
  parts.push(slice(span.endLine, 1, span.endCol));
  return parts.join("\n");
}

/**
 * Fail closed (SKOTT-T900) when the emitter dropped a contract: the
 * number of links must equal the number of source clauses and every
 * link's generated text must be present in the emitted `.rt`.
 */
export function assertContractPreservation(
  ast: FileAst,
  code: string,
  links: readonly EmitContractLink[],
): void {
  const expected = countContracts(ast);
  if (links.length !== expected) {
    throw new ContractDroppedError(
      `contract dropped by emitter: ${expected} source contract(s) but ${links.length} contract link(s) emitted; no .rt is written`,
    );
  }
  const lines = code.split("\n");
  const seen = new Set<string>();
  for (const link of links) {
    if (seen.has(link.id)) {
      throw new ContractDroppedError(`duplicate contract link id ${JSON.stringify(link.id)}`);
    }
    seen.add(link.id);
    const text = spanSlice(lines, link.genSpan);
    if (text.trim() === "" || !code.includes(text)) {
      throw new ContractDroppedError(
        `contract link ${link.id} generated text is absent from the .rt; no .rt is written`,
      );
    }
  }
}

const STD_ENUMS: Record<string, string[]> = {
  Option: ["Some", "None"],
  Result: ["Ok", "Err"],
  Ordering: ["Less", "Greater", "Equal"],
};

/** Split a raw generics list on top-level commas (respecting <>()[]). */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "<" || ch === "(" || ch === "[") depth++;
    else if (ch === ">" || ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim() !== "") out.push(cur.trim());
  return out;
}

/** Generic AST walk over plain node objects/arrays. */
function walkNode(node: unknown, visit: (o: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const x of node) walkNode(x, visit);
    return;
  }
  if (node !== null && typeof node === "object") {
    const o = node as Record<string, unknown>;
    visit(o);
    for (const v of Object.values(o)) walkNode(v, visit);
  }
}

function rootedAtThis(e: Expr): boolean {
  let cur: Expr = e;
  while (cur.k === "field" || cur.k === "index") cur = cur.obj;
  return cur.k === "ident" && cur.name === "this";
}

const ASSIGN_OPS_EMIT = new Set(["=", "+=", "-=", "*=", "/=", "%=", "<<=", ">>="]);

type AstNode = Record<string, unknown>;

/** If `node` is a `*`-chain over an identifier, return [name, depth]. */
function derefChainBase(node: AstNode): { name: string; depth: number } | null {
  let depth = 0;
  let cur: unknown = node;
  while (
    cur !== null &&
    typeof cur === "object" &&
    (cur as AstNode).k === "unary" &&
    (cur as AstNode).op === "*"
  ) {
    depth++;
    cur = (cur as AstNode).expr;
  }
  if (depth === 0) return null;
  if (cur !== null && typeof cur === "object" && (cur as AstNode).k === "ident") {
    return { name: (cur as AstNode).name as string, depth };
  }
  return null;
}

/**
 * Max deref depth per closure parameter in a body. A nested closure that
 * rebinds a name shadows it; other names keep counting through nesting.
 * A parameter dereferenced only as a `match` scrutinee strips in the body
 * but keeps a plain pattern (match ergonomics dereferences it there) —
 * those names land in `stripOnly`.
 */
function closureDerefDepths(
  body: Expr | Stmt[],
  params: readonly string[],
): { pattern: Map<string, number>; stripOnly: Set<string> } {
  const depths = new Map<string, number>();
  const stripOnly = new Set<string>();
  const active = new Set(params);
  const walk = (node: unknown, act: Set<string>): void => {
    if (Array.isArray(node)) {
      for (const x of node) walk(x, act);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const o = node as AstNode;
    if (o.k === "closure") {
      const inner = new Set(act);
      for (const p of o.params as { name: string }[]) inner.delete(p.name);
      walk(o.body, inner);
      return;
    }
    if (o.k === "match") {
      let scrut: unknown = o.scrut;
      while (scrut !== null && typeof scrut === "object" && (scrut as AstNode).k === "paren")
        scrut = (scrut as AstNode).expr;
      const chain =
        scrut !== null && typeof scrut === "object" ? derefChainBase(scrut as AstNode) : null;
      if (chain && act.has(chain.name)) stripOnly.add(chain.name);
      else walk(o.scrut, act);
      walk(o.arms, act);
      return;
    }
    const chain = derefChainBase(o);
    if (chain && act.has(chain.name)) {
      depths.set(chain.name, Math.max(depths.get(chain.name) ?? 0, chain.depth));
      return;
    }
    for (const v of Object.values(o)) walk(v, act);
  };
  walk(body, active);
  return { pattern: depths, stripOnly };
}

/** Strip `*` chains over the given parameters (they hoist to the pattern). */
function stripParamDerefs<T>(node: T, act: Set<string>): T {
  const tx = (n: unknown, a: Set<string>): unknown => {
    if (Array.isArray(n)) return n.map((x) => tx(x, a));
    if (n === null || typeof n !== "object") return n;
    const o = n as AstNode;
    const chain = derefChainBase(o);
    if (chain && a.has(chain.name)) {
      let cur: unknown = o;
      while ((cur as AstNode).k === "unary" && (cur as AstNode).op === "*")
        cur = (cur as AstNode).expr;
      return tx(cur, a);
    }
    if (o.k === "closure") {
      const inner = new Set(a);
      for (const p of o.params as { name: string }[]) inner.delete(p.name);
      const out: AstNode = {};
      for (const [k, v] of Object.entries(o)) out[k] = k === "body" ? tx(v, inner) : tx(v, a);
      return out;
    }
    const out: AstNode = {};
    for (const [k, v] of Object.entries(o)) out[k] = tx(v, a);
    return out;
  };
  return tx(node, act) as T;
}

/** Does the body assign through `this`, or call a method on a `this` field? */
function bodyMutatesThis(body: Stmt[]): boolean {
  let found = false;
  walkNode(body, (o) => {
    if (found) return;
    if (o.k === "binary" && ASSIGN_OPS_EMIT.has(o.op as string)) {
      const left = o.left as Expr | undefined;
      if (left && rootedAtThis(left)) found = true;
    }
    if (o.k === "methodCall") {
      const obj = o.obj as Expr | undefined;
      if (obj && (obj.k === "field" || obj.k === "index") && rootedAtThis(obj)) found = true;
    }
  });
  return found;
}

class Emitter {
  enumVariants = new Map<string, Set<string>>();
  typeNames = new Set<string>();
  /** Declared const names: never snake-cased in any emit position. */
  constNames = new Set<string>();
  /** Declared fn names in emitted (snake_case) form, for rename freshness. */
  declaredFnNames = new Set<string>();
  /** Alias names already claimed by synthesis in this file. */
  claimedTypeNames = new Set<string>();
  /** Factory rename targets already claimed in this file. */
  claimedFnNames = new Set<string>();
  /** Numeric consts inlined at array-length uses (declaration dropped). */
  inlinedConsts = new Map<string, string>();
  droppedConsts = new Set<unknown>();
  /** Enclosing impl's self type name (for struct-update elision). */
  selfType: string | null = null;
  /** Synthesised type aliases: structural type key -> alias name. */
  typeAliases = new Map<string, string>();
  /** Alias declarations to insert before a top-level item. */
  aliasInserts = new Map<unknown, { text: string; src: number }[]>();
  /** Iterator-factory fns renamed at emit time: original name -> lowering. */
  factoryRenames = new Map<string, { to: string; retText: string }>();
  /** Closures destructured by their enclosing let: node -> binding. */
  closureBindings = new Map<unknown, { index: number; arity: number; name: string }>();
  /** SKOTT-T2xx warnings collected while emitting (E02-S04 AC4). */
  warnings: EmitWarning[] = [];
  /** `.rt` import paths already emitted as a module declaration (dedupe). */
  rtImportMods = new Set<string>();

  collect(items: Item[]): void {
    for (const it of items) {
      if (it.k === "enum") {
        this.typeNames.add(it.name);
        this.enumVariants.set(it.name, new Set(it.variants.map((v) => v.name)));
      } else if (it.k === "record" || it.k === "alias" || it.k === "trait") {
        this.typeNames.add(it.name);
      } else if (it.k === "assocType") {
        this.typeNames.add(it.name);
      } else if (it.k === "const") {
        this.constNames.add(it.name);
      } else if (it.k === "fn") {
        this.declaredFnNames.add(snake(it.name));
      }
      if (it.k === "mod" && it.items) {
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
    this.computeInlinedConsts(ast.items);
    this.computeFactoryRenames(ast.items);
    this.computeTypeAliases(ast.items);
    this.computeClosureBindings(ast.items);
    const out: Chunk[] = [];
    for (const it of ast.items) {
      out.push(...(this.aliasInserts.get(it) ?? []));
      out.push(...this.item(it, 0));
    }
    return out;
  }

  /** Structural key for a type (length consts already inlined). */
  typeKeyOf(t: TypeNode): string {
    switch (t.k) {
      case "named":
        return `n:${t.path.join("::")}<${t.args.map((a) => this.typeKeyOf(a)).join(",")}>`;
      case "borrow":
        return `b:${t.mut ? "mut " : ""}${t.lifetime ?? ""}:${this.typeKeyOf(t.inner)}`;
      case "tuple":
        return `t:(${t.elems.map((e) => this.typeKeyOf(e)).join(",")})`;
      case "array": {
        const len = t.len !== null ? (this.inlinedConsts.get(t.len) ?? t.len) : "";
        return `a:[${this.typeKeyOf(t.inner)};${len}]`;
      }
      case "dyn":
        return `d:${this.typeKeyOf(t.inner)}`;
      case "lifetime":
        return `l:${t.v}`;
      case "num":
        return `z:${t.v}`;
    }
  }

  /**
   * Iterator factory lowering: a free fn named `<Type><Suffix>` returning
   * `<Type>` (built by a struct literal), where `<Type>` implements
   * `Iterator`, emits as `fn <type>() -> impl Iterator<Item = ...>` and its
   * call sites follow the rename (E02-S03 AC5, sequences `CollatzChain`).
   */
  computeFactoryRenames(items: Item[]): void {
    const itemTypes = new Map<string, TypeNode>();
    const scanImpls = (list: Item[]): void => {
      for (const it of list) {
        if (it.k === "impl" && it.traitPath?.k === "named" && it.head.k === "named") {
          const trait = it.traitPath.path[it.traitPath.path.length - 1];
          const selfName = it.head.path[it.head.path.length - 1];
          if (trait === "Iterator" && selfName) {
            const assoc = it.items.find((x) => x.k === "assocType" && x.name === "Item");
            if (assoc?.k === "assocType") itemTypes.set(selfName, assoc.ty);
          }
        }
        if (it.k === "mod" && it.items) scanImpls(it.items);
        else if (it.k === "impl" || it.k === "trait") scanImpls(it.items);
      }
    };
    scanImpls(items);
    if (itemTypes.size === 0) return;
    for (const it of items) {
      if (it.k !== "fn") continue;
      const ret = it.ret;
      if (!ret || ret.k !== "named" || ret.path.length !== 1) continue;
      const typeName = ret.path[0]!;
      const itemTy = itemTypes.get(typeName);
      if (!itemTy) continue;
      if (!it.name.startsWith(typeName) || it.name.length <= typeName.length) continue;
      const body = it.body ?? [];
      const last = body[body.length - 1];
      const builds =
        last?.k === "expr" && last.expr.k === "structLit" && last.expr.path[0] === typeName;
      if (!builds) continue;
      // Name-freshness chokepoint: never rename onto a name another
      // declaration already emits (or an earlier rename claimed).
      const to = snake(typeName);
      if (this.declaredFnNames.has(to) || this.claimedFnNames.has(to)) continue;
      this.claimedFnNames.add(to);
      this.factoryRenames.set(it.name, {
        to: snake(typeName),
        retText: `impl Iterator<Item = ${this.typeStr(itemTy)}>`,
      });
    }
  }

  /**
   * Tuple-closure destructure: a single-parameter closure whose whole body
   * is `param.<n>`, let-bound through a tuple pattern, emits as
   * `|&(_, name, ...)| name` with the pattern's binding at index n
   * (E02-S03 AC5, sequences `MaxByKey((pair) => pair.1)`).
   */
  computeClosureBindings(items: Item[]): void {
    walkNode(items, (o) => {
      if (o.k !== "let" || !o.value) return;
      const pattern = o.pattern as Pattern | undefined;
      if (!pattern || pattern.k !== "tuple") return;
      const elems = pattern.elems;
      walkNode(o.value, (v) => {
        if (v.k !== "closure") return;
        const params = v.params as { name: string }[];
        if (params.length !== 1) return;
        const body = v.body as Expr | Stmt[];
        if (Array.isArray(body) || body.k !== "field") return;
        const obj = body.obj as Expr;
        if (obj.k !== "ident" || obj.name !== params[0]!.name) return;
        if (!/^[0-9]+$/.test(body.name as string)) return;
        const index = Number(body.name);
        const elem = elems[index];
        if (!elem || elem.k !== "ident") return;
        this.closureBindings.set(v, { index, arity: elems.length, name: elem.name });
      });
    });
  }

  /**
   * Repeated-type alias synthesis: a complex type used as the whole type of
   * >=3 parameters/lets, always under the same binding name, factors into
   * `type <Name> = <type>;` before the first such item (E02-S03 AC5, maze
   * `Vec<Vec<char>>` bound as `grid` -> `type Grid`). Types also used as
   * fields, returns, or const types are never factored.
   */
  computeTypeAliases(items: Item[]): void {
    interface Occ {
      key: string;
      name: string;
      top: Item;
      ty: TypeNode;
      line: number;
    }
    const occs: Occ[] = [];
    const banned = new Set<string>();
    const banType = (t: TypeNode): void => {
      banned.add(this.typeKeyOf(t));
      walkNode(t, (o) => {
        const kinds = new Set(["named", "borrow", "tuple", "array", "dyn", "lifetime", "num"]);
        if (
          typeof o.k === "string" &&
          kinds.has(o.k) &&
          ("path" in o || "inner" in o || "elems" in o || "v" in o)
        ) {
          banned.add(this.typeKeyOf(o as unknown as TypeNode));
        }
      });
    };
    const scanLets = (body: Stmt[], top: Item): void => {
      walkNode(body, (o) => {
        if (o.k === "let" && (o.pattern as Pattern | undefined)?.k === "ident" && o.ty) {
          const rawTy = o.ty as TypeNode;
          const ty = rawTy.k === "borrow" ? rawTy.inner : rawTy;
          occs.push({
            key: this.typeKeyOf(ty),
            name: (o.pattern as { name: string }).name,
            top,
            ty,
            line: o.line as number,
          });
        }
      });
    };
    const scan = (list: Item[], top: Item | null): void => {
      for (const it of list) {
        const curTop = top ?? it;
        if (it.k === "fn") {
          for (const p of it.params) {
            if (p.isReceiver || !p.ty) continue;
            const effTy = p.ty.k === "borrow" ? p.ty.inner : p.ty;
            occs.push({
              key: this.typeKeyOf(effTy),
              name: p.name,
              top: curTop,
              ty: effTy,
              line: p.line,
            });
          }
          if (it.ret) banType(it.ret);
          if (it.body) scanLets(it.body, curTop);
        } else if (it.k === "record") {
          for (const f of it.fields ?? []) banType(f.ty);
          for (const f of it.tupleFields ?? []) banType(f);
        } else if (it.k === "enum") {
          for (const v of it.variants) {
            for (const f of v.fields) banType(f);
            for (const f of v.structFields) banType(f.ty);
          }
        } else if (it.k === "const") {
          if (it.ty) banType(it.ty);
        } else if (it.k === "mod" && it.items) scan(it.items, curTop);
        else if (it.k === "impl" || it.k === "trait") scan(it.items, curTop);
      }
    };
    scan(items, null);
    const byKey = new Map<string, Occ[]>();
    for (const o of occs) {
      const arr = byKey.get(o.key) ?? [];
      arr.push(o);
      byKey.set(o.key, arr);
    }
    for (const [key, arr] of byKey) {
      if (arr.length < 3 || banned.has(key)) continue;
      const first = arr[0]!;
      if (first.ty.k !== "named" || first.ty.args.length === 0) continue;
      if (!arr.every((o) => o.name === first.name)) continue;
      if (first.name.length < 2 || !/^[a-z]/.test(first.name)) continue;
      const aliasName = first.name
        .split("_")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("");
      // Name-freshness chokepoint: never synthesise an alias whose name
      // a declaration in this file already owns (wrong-type rewrite).
      if (this.typeNames.has(aliasName) || this.claimedTypeNames.has(aliasName)) continue;
      this.claimedTypeNames.add(aliasName);
      const tyText = this.typeStr(first.ty);
      this.typeAliases.set(key, aliasName);
      const inserts = this.aliasInserts.get(first.top) ?? [];
      inserts.push({ text: `type ${aliasName} = ${tyText};`, src: first.line });
      this.aliasInserts.set(first.top, inserts);
    }
  }

  /**
   * A numeric const used ONLY as an array-type length inlines its literal
   * at those lengths and its declaration is dropped (E02-S03 AC5, maze).
   * A const used anywhere else (expressions, repeat lengths) stays named.
   */
  computeInlinedConsts(items: Item[]): void {
    const consts: Extract<Item, { k: "const" }>[] = [];
    const gather = (list: Item[]): void => {
      for (const it of list) {
        if (it.k === "const") consts.push(it);
        else if (it.k === "mod" && it.items) gather(it.items);
        else if (it.k === "impl" || it.k === "trait") gather(it.items);
      }
    };
    gather(items);
    for (const c of consts) {
      if (c.value.k !== "lit" || c.value.tokKind !== "num") continue;
      let lenUses = 0;
      let otherUses = 0;
      walkNode(items, (o) => {
        if (o.k === "array" && typeof o.len === "string") {
          if (o.len === c.name) lenUses++;
        } else if (o.k === "ident" && o.name === c.name) {
          otherUses++;
        } else if (
          o.k === "path" &&
          Array.isArray(o.segs) &&
          (o.segs as string[]).includes(c.name)
        ) {
          otherUses++;
        } else if (o.k === "macro" && Array.isArray(o.tokens)) {
          for (const t of o.tokens as { v: string }[]) if (t.v === c.name) otherUses++;
        }
      });
      if (lenUses > 0 && otherUses === 0) {
        this.inlinedConsts.set(c.name, c.value.v);
        this.droppedConsts.add(c);
      }
    }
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
        const head = segs.map((s, i) =>
          i === 0 && capitalised(s) && !isAllCaps(s) ? snake(s) : s,
        );
        return [{ text: `${pad}use ${head.join("::")};`, src: it.line }];
      }
      case "rtBlock":
        return [{ text: it.body, src: it.line, rtSpan: it.srcSpan }];
      case "rtImport": {
        // E02-S04 AC2: a usable module declaration, not a comment — the
        // driver stages the imported .rt beside the generated output as
        // `<stem>.rt`, and a plain `mod <stem>;` loads it from there.
        // (`#[path = "<path>"]` is NOT used: the pinned compiler's
        // bodies step rejects the `path` attribute as unknown, verified
        // live on r38 — plain-mod resolution is the working route.)
        const stem = it.path.split("/").pop()?.split("\\").pop()?.replace(/\.rt$/, "") ?? "";
        if (this.rtImportMods.has(stem)) return [];
        this.rtImportMods.add(stem);
        return [{ text: `${pad}mod ${stem};`, src: it.line }];
      }
      case "mod": {
        if (it.items === null) {
          if (it.fileScoped === true) {
            // E02-S04 AC3: never dropped silently — an empty wrapper.
            const out = this.attrs(it.attrs, ind, it.line);
            out.push({
              text: `${pad}${it.isPub ? "pub " : ""}mod ${snake(it.name)} {}`,
              src: it.line,
            });
            return out;
          }
          return [
            {
              text: `${pad}// namespace ${it.name}; (file-scoped; dropped by the spike emitter)`,
              src: it.line,
            },
          ];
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
          out.push({
            text: `${pad}${pub}struct ${it.name}${gen}(${it.tupleFields
              .map((f) => this.typeStr(f))
              .join(", ")});`,
            src: it.line,
          });
          return out;
        }
        if (it.fields !== null && it.fields.length === 0) {
          // Unit struct: `record Asleep {}` emits `struct Asleep;`.
          out.push({ text: `${pad}${pub}struct ${it.name}${gen};`, src: it.line });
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
            s +=
              " { " +
              v.structFields.map((f) => `${fieldName(f.name)}: ${this.typeStr(f.ty)}`).join(", ") +
              " }";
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
      case "alias": {
        const out = this.attrs(it.attrs, ind, it.line);
        const pub = it.isPub ? "pub " : "";
        const gen = it.generics ? `<${it.generics}>` : "";
        out.push({
          text: `${pad}${pub}type ${it.name}${gen} = ${this.typeStr(it.ty)};`,
          src: it.line,
        });
        return out;
      }
      case "impl": {
        const out: Chunk[] = [];
        const head = it.traitPath
          ? `${this.typeStr(it.traitPath)} for ${this.typeStr(it.head)}`
          : this.typeStr(it.head);
        // Inline impl bounds lower to a where clause: impl<T: B> X<T> emits
        // `impl<T> X<T> where T: B,`. A written where clause passes through.
        let gen = it.generics ? `<${it.generics}>` : "";
        let whereText = it.whereClause ? ` where ${it.whereClause}` : "";
        if (!it.whereClause && it.generics) {
          const params = splitTopLevel(it.generics);
          const names: string[] = [];
          const bounds: string[] = [];
          for (const p of params) {
            const colon = p.indexOf(":");
            if (colon >= 0) {
              names.push(p.slice(0, colon).trim());
              bounds.push(p.trim());
            } else names.push(p);
          }
          // Canonical form: bounds stay inline unless one carries an
          // associated-type binding (`Mul<Output = T>`), which lowers to a
          // where clause. Short plain bounds (impl<T: Ord>) stay inline.
          const complex = bounds.some((b) => b.includes("<") && b.includes("="));
          if (bounds.length > 0 && complex) {
            gen = names.length ? `<${names.join(", ")}>` : "";
            whereText = ` where ${bounds.join(", ")},`;
          }
        }
        out.push({ text: `${pad}impl${gen} ${head}${whereText} {`, src: it.line });
        const prevSelf = this.selfType;
        const headSegs = it.head.k === "named" ? it.head.path : [];
        this.selfType = headSegs[headSegs.length - 1] ?? null;
        out.push(...this.items(it.items, ind + 1));
        this.selfType = prevSelf;
        out.push({ text: pad + "}", src: it.line });
        return out;
      }
      case "assocType":
        return [{ text: `${pad}type ${it.name} = ${this.typeStr(it.ty)};`, src: it.line }];
      case "const": {
        if (this.droppedConsts.has(it)) return [];
        const out = this.attrs(it.attrs, ind, it.line);
        const pub = it.isPub ? "pub " : "";
        const ty = it.ty ? `: ${this.typeStr(it.ty)}` : "";
        out.push({
          text: `${pad}${pub}const ${it.name}${ty} = ${this.exprStr(it.value, ind)};`,
          src: it.line,
        });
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
    // Owned self: `mut self` when the body mutates through `this`.
    if (fn.body !== null && bodyMutatesThis(fn.body)) return "mut self";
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
    const factory = this.factoryRenames.get(fn.name);
    const ret = factory ? ` -> ${factory.retText}` : fn.ret ? ` -> ${this.typeStr(fn.ret)}` : "";
    const whereText = fn.whereClause ? ` where ${fn.whereClause}` : "";
    out.push({
      text: `${pad}${pub}fn ${factory ? factory.to : snake(fn.name)}${gen}(${params.join(
        ", ",
      )})${ret}${whereText}`,
      src: fn.line,
    });
    for (const c of fn.contracts) {
      const name = c.name ? ` ${c.name}` : "";
      out.push({
        text: `${pad}    ${c.kind}${name} { ${this.exprStr(c.expr, ind + 1, true)} }`,
        src: c.line,
        contract: {
          kind: c.kind,
          srcSpan: {
            startLine: c.line,
            startCol: c.col ?? 1,
            endLine: c.endLine ?? c.line,
            endCol: c.endCol ?? pad.length + c.kind.length + 1,
          },
        },
      });
    }
    if (fn.body === null) {
      out[out.length - 1]!.text += ";";
      return out;
    }
    out[out.length - 1]!.text += " {";
    out.push(...this.stmts(fn.body, ind + 1));
    out.push({ text: pad + "}", src: fn.line });
    return out;
  }

  stmts(list: Stmt[], ind: number): Chunk[] {
    const out: Chunk[] = [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      // Single-use let feeding a println! argument inlines into the macro:
      // `let line: String = row.Iter().Collect<String>(); println!("{}", line);`
      // emits the value inline. Closure-bearing values and self-references
      // keep their let (the Display-impl shape).
      const next = list[i + 1];
      if (
        s.k === "let" &&
        s.ty !== null &&
        s.pattern.k === "ident" &&
        s.value !== null &&
        s.elseBody === null &&
        next?.k === "expr" &&
        next.expr.k === "macro" &&
        next.expr.name === "println"
      ) {
        const varName = s.pattern.name;
        let mentions = 0;
        let hasClosure = false;
        walkNode(s.value, (o) => {
          if (o.k === "ident" && o.name === varName) mentions++;
          if (o.k === "closure") hasClosure = true;
        });
        const macro = next.expr;
        // Only the sole-argument shape inlines: println!("{}", x).
        const soleArg =
          macro.tokens.length === 3 &&
          macro.tokens[0]!.t === "str" &&
          macro.tokens[1]!.v === "," &&
          macro.tokens[2]!.t === "id" &&
          macro.tokens[2]!.v === varName;
        // Dead-binding proof: the binding must have NO use anywhere in
        // the remaining statements (ident nodes, macro tokens, or a
        // shadowing pattern) — otherwise deleting the let dangles it.
        let laterUses = 0;
        walkNode(list.slice(i + 2), (o) => {
          if (o.k === "ident" && o.name === varName) laterUses++;
          if (o.k === "macro" && Array.isArray(o.tokens)) {
            for (const t of o.tokens as { t: string; v: string }[])
              if (t.t === "id" && t.v === varName) laterUses++;
          }
        });
        if (mentions === 0 && !hasClosure && soleArg && laterUses === 0) {
          try {
            const valueToks = lex(this.exprStr(s.value, ind)).filter((t) => t.t !== "eof");
            const newToks = macro.tokens.flatMap((t) =>
              t.t === "id" && t.v === varName ? valueToks : [t],
            );
            out.push({
              text:
                this.ind(ind) +
                this.macroStr({ ...macro, tokens: newToks }) +
                (next.semi ? ";" : ""),
              src: next.line,
            });
            i++; // consume the println statement too
            continue;
          } catch (err) {
            console.error("[emitter.stmts] println let-inline lex failed; keeping the let", err);
            // Fall through to ordinary emission below.
          }
        }
      }
      out.push(...this.stmt(s, ind));
    }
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
      case "rtBlock":
        // Statement-level escape hatch: chunk text is exactly the verbatim
        // body, so the rtSpan branch maps it as ONE segment (like items).
        return [{ text: s.body, src: s.line, rtSpan: s.srcSpan }];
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
        return [
          { text: `${pad}return${s.value ? " " + this.exprStr(s.value, ind) : ""};`, src: s.line },
        ];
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
    const alias = this.typeAliases.get(this.typeKeyOf(t));
    if (alias !== undefined) return alias;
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
      case "array": {
        const lenStr = t.len !== null ? (this.inlinedConsts.get(t.len) ?? t.len) : null;
        return `[${this.typeStr(t.inner)}${lenStr !== null ? "; " + lenStr : ""}]`;
      }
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
        const name =
          !this.constNames.has(p.name) &&
          capitalised(p.name) &&
          !isAllCaps(p.name) &&
          !this.typeNames.has(p.name) &&
          !stdVariants.includes(p.name)
            ? snake(p.name)
            : p.name;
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
          s +=
            " { " +
            p.structFields
              .map((f) =>
                f.pattern
                  ? `${fieldName(f.name)}: ${this.patternStr(f.pattern)}`
                  : fieldName(f.name),
              )
              .join(", ") +
            " }";
        }
        return s;
      }
    }
  }

  pathStr(segs: string[]): string {
    return segs
      .map((seg, i) => {
        if (i === 0) return seg === "this" ? "self" : seg;
        const parent = segs[i - 1]!;
        if (parent === "Self") return capitalised(seg) && !isAllCaps(seg) ? snake(seg) : seg;
        if (this.isEnumType(parent)) return seg;
        if (!capitalised(seg) || isAllCaps(seg)) return seg;
        // `Type::Method` (second segment) is a function: snake_case it.
        // Deeper segments are usually types (`std::cmp::Reverse` stays), except
        // under `std::mem`, whose members are functions (`mem::Replace`).
        if (i === 1) return snake(seg);
        if (parent === "mem") return snake(seg);
        return seg;
      })
      .join("::");
  }

  calleeStr(e: Expr, ind: number): string {
    if (e.k === "ident") {
      if (e.name === "this") return "self";
      if (this.constNames.has(e.name)) return e.name;
      const factory = this.factoryRenames.get(e.name);
      if (factory) return factory.to;
      const stdVariants = Object.values(STD_ENUMS).flat();
      if (
        capitalised(e.name) &&
        !isAllCaps(e.name) &&
        !this.typeNames.has(e.name) &&
        e.name !== "Self" &&
        !stdVariants.includes(e.name)
      )
        return snake(e.name);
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
    // E02-S04 AC4: a format string capturing a capitalised binding
    // (`"{Title}"`) warns SKOTT-T201 — the token rewrite snake-cases
    // the binding outside strings but cannot rewrite inside them, so
    // the emitted capture name may no longer match the binding.
    for (const tok of e.tokens) {
      if (tok.t !== "str") continue;
      for (const m of tok.v.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?\}/g)) {
        // `{{Name}}` is an escaped literal brace pair in a format string,
        // not a capture — skip matches glued to another brace on either side.
        const at = m.index ?? 0;
        if (tok.v[at - 1] === "{" || tok.v[at + m[0].length] === "}") continue;
        const name = m[1] ?? "";
        if (capitalised(name) && !isAllCaps(name)) {
          const startCol = tok.col + (m.index ?? 0);
          this.warnings.push({
            code: DIAGNOSTIC_CODES.MACRO_CAPTURED_NAME,
            message: `macro format string captures capitalised binding '${name}'; the name is not rewritten inside the string — use a lowercase binding or a positional argument`,
            line: tok.line,
            col: startCol,
            endCol: startCol + (m[0]?.length ?? 1),
          });
        }
      }
    }
    const toks = e.tokens.map((tok, i, arr) => {
      if (tok.t !== "id") return tok.v;
      const prev = arr[i - 1];
      const next = arr[i + 1];
      if (tok.v === "this") return "self";
      if (this.constNames.has(tok.v)) return tok.v;
      if (tok.v === "in" && prev?.v !== "." && prev?.v !== "::") return "&";
      if (tok.v === "ref" && prev?.v !== "." && prev?.v !== "::") return "&mut";
      if (prev?.v === ".") return fieldName(tok.v);
      if (prev?.v === "::" && next?.v === "(") {
        const parent = arr[i - 2]?.v ?? "";
        if (parent && !this.isEnumType(parent))
          return capitalised(tok.v) && !isAllCaps(tok.v) ? snake(tok.v) : tok.v;
        return tok.v;
      }
      if (prev?.v === "::") return tok.v;
      if (next?.v === "::") return tok.v;
      if (next?.v === "(") {
        if (this.typeNames.has(tok.v) || this.isEnumType(tok.v) || tok.v === "Self") return tok.v;
        return capitalised(tok.v) && !isAllCaps(tok.v) ? snake(tok.v) : tok.v;
      }
      if (next?.v === ":") return fieldName(tok.v);
      if (
        (next?.v === "," || next?.v === "}" || next?.v === ")") &&
        capitalised(tok.v) &&
        !this.typeNames.has(tok.v) &&
        !isAllCaps(tok.v)
      ) {
        return snake(tok.v);
      }
      return tok.v;
    });
    // Unit-struct values inside macros drop their empty braces:
    // `Box::New(Asleep {})` emits `Box::new(Asleep)`.
    const pairs = toks.map((v, i) => ({
      t: e.tokens[i]!.t,
      v,
      line: e.tokens[i]!.line,
      col: e.tokens[i]!.col,
    }));
    const filtered: typeof pairs = [];
    for (let i = 0; i < pairs.length; i++) {
      if (
        pairs[i]!.v === "{" &&
        pairs[i + 1]?.v === "}" &&
        filtered.length > 0 &&
        capitalised(filtered[filtered.length - 1]!.v)
      ) {
        i++; // skip the matching '}' too
        continue;
      }
      filtered.push(pairs[i]!);
    }
    const joined = joinRaw(filtered as never);
    const name = e.name;
    return `${name}!${e.delims[0]}${joined}${e.delims[1]}`;
  }

  // Render the base of a postfix suffix (.old/.new/.now views, .field,
  // [index], `?`, `as T`). A suffix binds to the whole preceding
  // expression only when that expression is atomic or self-delimiting;
  // otherwise the suffix would bind to its last operand alone
  // (`x + 1.old`, `specs.inc x.old`, `specs.inc x.v`). In spec mode calls
  // lower to juxtaposition (`specs.inc x`), so a call/method-call base
  // needs parentheses there; binary/unary/cast/range bases need them in
  // every mode (the parser's precedence means they only arise in spec
  // position or under an explicit paren, which already self-delimits).
  postfixBaseStr(e: Expr, ind: number, spec: boolean): string {
    const s = this.exprStr(e, ind, spec);
    const wrap =
      e.k === "binary" ||
      e.k === "unary" ||
      e.k === "cast" ||
      e.k === "range" ||
      (spec && (e.k === "call" || e.k === "methodCall" || e.k === "try"));
    return wrap ? `(${s})` : s;
  }

  exprStr(e: Expr, ind: number, spec = false): string {
    const pad = this.ind(ind);
    switch (e.k) {
      case "rtBlock":
        // Expression-level escape hatch: body verbatim inline.
        return e.body;
      case "lit":
        return e.v;
      case "ident": {
        if (e.name === "this") return "self";
        if (this.constNames.has(e.name)) return e.name;
        const factory = this.factoryRenames.get(e.name);
        if (factory) return factory.to;
        // A bare capitalised identifier in expression position is a free
        // function reference (e.g. `.Map(Normalize)`): snake_case it, unless
        // it names a type or a std enum variant.
        const stdVariants = Object.values(STD_ENUMS).flat();
        if (
          capitalised(e.name) &&
          !isAllCaps(e.name) &&
          !this.typeNames.has(e.name) &&
          e.name !== "Self" &&
          !stdVariants.includes(e.name)
        ) {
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
          // docs/contract-subset.md mapping: || lowers to AnTT ⊎ (∨ is not
          // the or operator AnTT clauses use), && to ×.
          op = { "==": "≡", "!=": "≢", "&&": "×", "||": "⊎", "<=": "≤", ">=": "≥" }[op] ?? op;
        }
        return `${this.exprStr(e.left, ind, spec)} ${op} ${this.exprStr(e.right, ind, spec)}`;
      }
      case "unary": {
        const inner = this.postfixBaseStr(e.expr, ind, spec);
        if (e.op === "&mut") return `&mut ${inner}`;
        return `${e.op}${inner}`;
      }
      case "cast":
        return `${this.postfixBaseStr(e.expr, ind, spec)} as ${this.typeStr(e.ty)}`;
      case "call": {
        if (
          spec &&
          e.callee.k === "ident" &&
          e.args.length === 1 &&
          (e.callee.name === "old" || e.callee.name === "new" || e.callee.name === "now")
        ) {
          // docs/contract-subset.md mapping table: old(e) -> e.old, and the
          // symmetric new(e) -> e.new, now(e) -> e.now. The argument is a
          // postfix base: non-atomic args keep their parentheses so the
          // view suffix binds to the whole argument, not its last operand
          // (old(x + 1) -> (x + 1).old, never x + 1.old).
          const viewBase =
            e.args[0]!.k === "lit"
              ? `(${this.exprStr(e.args[0]!, ind, true)})`
              : this.postfixBaseStr(e.args[0]!, ind, true);
          return `${viewBase}.${e.callee.name}`;
        }
        if (spec) {
          // AnTT application is juxtaposition: f(a, b) lowers to `f a b`
          // (binary arguments keep parentheses so precedence survives).
          const args = e.args.map((a) => {
            const s = this.exprStr(a, ind, true);
            return a.k === "binary" ? `(${s})` : s;
          });
          return `${this.calleeStr(e.callee, ind)}${args.length ? " " + args.join(" ") : ""}`;
        }
        return `${this.calleeStr(e.callee, ind)}(${e.args
          .map((a) => this.exprStr(a, ind, spec))
          .join(", ")})`;
      }
      case "methodCall": {
        const tf = e.turbofish ? `::<${e.turbofish}>` : "";
        if (spec) {
          // specs.X(a) lowers to AnTT application `specs.x a` (see call case).
          const args = e.args.map((a) => {
            const s = this.exprStr(a, ind, true);
            return a.k === "binary" ? `(${s})` : s;
          });
          return `${this.postfixBaseStr(e.obj, ind, true)}.${fieldName(e.name)}${tf}${args.length ? " " + args.join(" ") : ""}`;
        }
        return `${this.postfixBaseStr(e.obj, ind, spec)}.${fieldName(e.name)}${tf}(${e.args
          .map((a) => this.exprStr(a, ind, spec))
          .join(", ")})`;
      }
      case "field":
        return `${this.postfixBaseStr(e.obj, ind, spec)}.${fieldName(e.name)}`;
      case "index": {
        // Index ranges from literal 0 elide the start: s[0..n] -> s[..n].
        const idx =
          e.idx.k === "range" && e.idx.lo?.k === "lit" && e.idx.lo.v === "0" && !e.idx.inclusive
            ? { ...e.idx, lo: null }
            : e.idx;
        return `${this.postfixBaseStr(e.obj, ind, spec)}[${this.exprStr(idx, ind, spec)}]`;
      }
      case "try":
        return `${this.postfixBaseStr(e.expr, ind, spec)}?`;
      case "tuple":
        return `(${e.elems.map((x) => this.exprStr(x, ind, spec)).join(", ")})`;
      case "array":
        return e.repeatLen
          ? `[${this.exprStr(e.elems[0]!, ind, spec)}; ${this.exprStr(e.repeatLen, ind, spec)}]`
          : `[${e.elems.map((x) => this.exprStr(x, ind, spec)).join(", ")}]`;
      case "range":
        return `${e.lo ? this.exprStr(e.lo, ind, spec) : ""}..${e.inclusive ? "=" : ""}${
          e.hi ? this.exprStr(e.hi, ind, spec) : ""
        }`;
      case "structLit": {
        if (e.fields.length === 0) return e.path.join("::");
        const pathStr = e.path.join("::");
        const isIdentity = (f: (typeof e.fields)[number]): boolean => {
          if (f.value === null) return false;
          const v = f.value;
          return (
            v.k === "field" && v.obj.k === "ident" && v.obj.name === "this" && v.name === f.name
          );
        };
        // Struct-update elision: identity fields of the enclosing self type
        // collapse to `..self` (Pos { row: self.row - 1, ..self }).
        const litType = e.path[e.path.length - 1];
        const kept = e.fields.filter((f) => !isIdentity(f));
        if (
          this.selfType !== null &&
          litType === this.selfType &&
          kept.length > 0 &&
          kept.length < e.fields.length
        ) {
          const keptStr = kept
            .map((f) =>
              f.value
                ? `${fieldName(f.name)}: ${this.exprStr(f.value, ind, spec)}`
                : fieldName(f.name),
            )
            .join(", ");
          return `${pathStr} { ${keptStr}, ..self }`;
        }
        const fields = e.fields
          .map((f) =>
            f.value
              ? `${fieldName(f.name)}: ${this.exprStr(f.value, ind, spec)}`
              : fieldName(f.name),
          )
          .join(", ");
        return `${pathStr} { ${fields} }`;
      }
      case "macro":
        return this.macroStr(e);
      case "block":
        return `{\n${this.blockChunks(e.stmts, ind + 1)}\n${pad}}`;
      case "if": {
        let s = `if ${this.exprStr(e.cond, ind, spec)} {\n${this.blockChunks(
          e.thenBody,
          ind + 1,
        )}\n${pad}}`;
        if (e.elseBody) {
          s += Array.isArray(e.elseBody)
            ? ` else {\n${this.blockChunks(e.elseBody, ind + 1)}\n${pad}}`
            : ` else ${this.exprStr(e.elseBody, ind, spec)}`;
        }
        return s;
      }
      case "ifLet": {
        let s = `if let ${this.patternStr(e.pattern)} = ${this.exprStr(
          e.value,
          ind,
          spec,
        )} {\n${this.blockChunks(e.thenBody, ind + 1)}\n${pad}}`;
        if (e.elseBody) {
          s += Array.isArray(e.elseBody)
            ? ` else {\n${this.blockChunks(e.elseBody, ind + 1)}\n${pad}}`
            : ` else ${this.exprStr(e.elseBody, ind, spec)}`;
        }
        return s;
      }
      case "while":
        return `while ${this.exprStr(e.cond, ind, spec)} {\n${this.blockChunks(
          e.body,
          ind + 1,
        )}\n${pad}}`;
      case "whileLet":
        return `while let ${this.patternStr(e.pattern)} = ${this.exprStr(
          e.value,
          ind,
          spec,
        )} {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
      case "loop":
        return `loop {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
      case "for":
        return `for ${this.patternStr(e.pattern)} in ${this.exprStr(
          e.iter,
          ind,
          spec,
        )} {\n${this.blockChunks(e.body, ind + 1)}\n${pad}}`;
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
        const binding = this.closureBindings.get(e);
        if (binding) {
          const parts: string[] = [];
          for (let i = 0; i < binding.arity; i++)
            parts.push(i === binding.index ? binding.name : "_");
          return `|&(${parts.join(", ")})| ${binding.name}`;
        }
        // Dereferences of a closure parameter in the body hoist onto the
        // Rust pattern: (n) => f[*n] emits |&n| f[n]; **x emits &&x.
        const names = e.params.map((p) => p.name);
        const { pattern: depths, stripOnly } = closureDerefDepths(e.body, names);
        const strip = new Set(names.filter((n) => (depths.get(n) ?? 0) > 0 || stripOnly.has(n)));
        const bodyNode = strip.size > 0 ? stripParamDerefs(e.body, strip) : e.body;
        const params = e.params
          .map((p) => "&".repeat(depths.get(p.name) ?? 0) + this.patternStr(p.pattern))
          .join(", ");
        const body = Array.isArray(bodyNode)
          ? `{\n${this.blockChunks(bodyNode, ind + 1)}\n${pad}}`
          : this.exprStr(bodyNode as Expr, ind, spec);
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
  segments: EmitSegment[];
  contractLinks: EmitContractLink[];
  warnings: EmitWarning[];
}

/**
 * Emit the `.rt` text plus SourceMap v1 side outputs. Segments are
 * recorded here, while chunks (each carrying its source line, and for
 * contracts its source span) are assembled into generated lines: every
 * generated token becomes one segment whose source line is the chunk's
 * source line and whose source columns are located on that source line
 * (cursor search; renamed/synthesised tokens fall back to the generated
 * column clamped to the source line). The `.rt` bytes are exactly the
 * chunks joined as before — the map is a side output only.
 */
export function emit(ast: FileAst, sourceText?: string): TranspileResult {
  const emitter = new Emitter();
  const chunks = emitter.emitFile(ast);
  const sourceLines = sourceText === undefined ? [] : sourceText.split("\n");
  const lines: string[] = [];
  const lineMap: Record<number, number> = {};
  const segments: EmitSegment[] = [];
  const contractLinks: EmitContractLink[] = [];
  const cursorBySrcLine = new Map<number, number>();
  let linkSeq = 0;
  // Tolerant generated-line tokenizer: the source lexer rejects the
  // unicode contract operators (≡ ≥ × …) the emitter itself produces,
  // so lines containing them are scanned directly (UTF-16 columns).
  const lexGenerated = (part: string): { v: string; col: number }[] => {
    if (!/[≡≢×∨≤≥∧⊎∀∃→]/.test(part)) {
      try {
        return lex(part)
          .filter((t) => t.t !== "eof")
          .map((t) => ({ v: t.v, col: t.col }));
      } catch (err) {
        console.error("[emitter.emit] generated line did not lex; tolerant scan", err);
      }
    }
    const out: { v: string; col: number }[] = [];
    const re = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_][A-Za-z0-9_]*|[0-9][A-Za-z0-9_.]*|\S/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(part)) !== null) out.push({ v: m[0], col: m.index + 1 });
    return out;
  };
  for (const c of chunks) {
    const chunkSegStart = segments.length;
    const parts = c.text.split("\n");
    const firstGenLine = lines.length + 1;
    if (c.rtSpan !== undefined) {
      // E02-S04 AC2: the whole verbatim body is ONE segment.
      for (const part of parts) {
        lines.push(part);
        lineMap[lines.length] = c.src;
      }
      segments.push({
        genLine: firstGenLine,
        genCol: 1,
        genEndLine: firstGenLine + parts.length - 1,
        genEndCol: (parts[parts.length - 1] ?? "").length + 1,
        srcLine: c.rtSpan.startLine,
        srcCol: c.rtSpan.startCol,
        srcEndLine: c.rtSpan.endLine,
        srcEndCol: c.rtSpan.endCol,
      });
      continue;
    }
    // Multi-line chunks (a whole for/match/switch statement carrying its
    // nested body lines) cannot be located on the chunk's first source
    // line alone: tokens are searched forward from a monotonic cursor
    // (exact, then case-insensitive, then underscore/case-normalised for
    // renamed identifiers), falling back to the chunk line when a token
    // is synthesised (e.g. `self` for `this`). Single-line chunks keep
    // the original per-line cursor search byte-for-byte.
    const multiLine = parts.length > 1 && sourceLines.length > 0;
    let fwdLine = c.src;
    let fwdCol0 = cursorBySrcLine.get(c.src) ?? 0;
    const normOf = (s: string): string => s.replaceAll("_", "").toLowerCase();
    const findForward = (tokV: string): { line: number; col0: number; endCol0: number } | null => {
      const isIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(tokV);
      const tokNorm = isIdent ? normOf(tokV) : "";
      const maxLine = Math.min(sourceLines.length, fwdLine + 500);
      const isIdChar = (ch: string): boolean => /[A-Za-z0-9_]/.test(ch);
      // Identifier tokens must match on word boundaries, never inside a
      // longer identifier (`in` inside `settings` derails the cursor).
      const bounded = (text: string, idx: number, len: number): boolean =>
        !isIdent ||
        ((idx === 0 || !isIdChar(text[idx - 1]!)) &&
          (idx + len >= text.length || !isIdChar(text[idx + len]!)));
      for (let ln = fwdLine; ln <= maxLine; ln++) {
        const text = sourceLines[ln - 1] ?? "";
        const from = ln === fwdLine ? fwdCol0 : 0;
        let exact = text.indexOf(tokV, from);
        while (exact >= 0 && !bounded(text, exact, tokV.length))
          exact = text.indexOf(tokV, exact + 1);
        if (exact >= 0) return { line: ln, col0: exact, endCol0: exact + tokV.length };
        if (!isIdent) continue;
        let ci = text.toLowerCase().indexOf(tokV.toLowerCase(), from);
        while (ci >= 0 && !bounded(text, ci, tokV.length))
          ci = text.toLowerCase().indexOf(tokV.toLowerCase(), ci + 1);
        if (ci >= 0) return { line: ln, col0: ci, endCol0: ci + tokV.length };
        if (tokNorm.length === 0) continue; // e.g. the `_` wildcard token
        // Normalised (PascalCase -> snake_case renames): map normalised
        // indices back to original columns via a per-line index table.
        let norm = "";
        const idxMap: number[] = [];
        for (let i = 0; i < text.length; i++) {
          const ch = text[i]!;
          if (ch === "_") continue;
          idxMap.push(i);
          norm += ch.toLowerCase();
        }
        // `from` is an original-text index; convert to normalised space
        // (count of non-underscore chars before it on this line).
        let fromNorm = 0;
        if (ln === fwdLine) {
          for (let i = 0; i < Math.min(from, text.length); i++) if (text[i] !== "_") fromNorm++;
        }
        let ni = norm.indexOf(tokNorm, fromNorm);
        while (ni >= 0) {
          const prevCh = ni > 0 ? norm[ni - 1]! : "";
          const nextCh = ni + tokNorm.length < norm.length ? norm[ni + tokNorm.length]! : "";
          if (!/[a-z0-9]/.test(prevCh) && !/[a-z0-9]/.test(nextCh)) break;
          ni = norm.indexOf(tokNorm, ni + 1);
        }
        if (ni >= 0) {
          const start0 = idxMap[ni]!;
          const endIdx = idxMap[ni + tokNorm.length - 1]!;
          return { line: ln, col0: start0, endCol0: endIdx + 1 };
        }
      }
      return null;
    };
    for (const part of parts) {
      lines.push(part);
      const genLine = lines.length;
      const srcContent = sourceLines[c.src - 1] ?? "";
      let cursor = cursorBySrcLine.get(c.src) ?? 0;
      const toks = lexGenerated(part);
      let partSrcLine: number | null = null;
      for (const tok of toks) {
        const genCol = tok.col;
        const genEndCol = genCol + tok.v.length;
        let srcLine = c.src;
        let srcCol = -1;
        let srcEndCol = -1;
        if (multiLine) {
          const hit = findForward(tok.v);
          if (hit !== null) {
            srcLine = hit.line;
            srcCol = hit.col0 + 1;
            srcEndCol = hit.endCol0 + 1;
            fwdLine = hit.line;
            fwdCol0 = hit.endCol0;
            if (partSrcLine === null) partSrcLine = hit.line;
          } else {
            srcCol = Math.min(genCol, (sourceLines[c.src - 1] ?? "").length + 1);
            srcEndCol = Math.max(srcCol, Math.min(srcCol + tok.v.length, srcContent.length + 1));
          }
        } else {
          if (srcContent.length > 0) {
            const idx = srcContent.indexOf(tok.v, cursor);
            if (idx >= 0) {
              srcCol = idx + 1;
              cursor = idx + tok.v.length;
            }
          }
          if (srcCol < 0) {
            srcCol = Math.min(genCol, srcContent.length + 1);
          }
          srcEndCol =
            srcContent.length > 0
              ? Math.max(srcCol, Math.min(srcCol + tok.v.length, srcContent.length + 1))
              : srcCol + tok.v.length;
        }
        segments.push({
          genLine,
          genCol,
          genEndLine: genLine,
          genEndCol,
          srcLine,
          srcCol,
          srcEndLine: srcLine,
          srcEndCol,
        });
      }
      lineMap[genLine] = partSrcLine ?? c.src;
      if (!multiLine) cursorBySrcLine.set(c.src, cursor);
    }
    // Chunk-range segment (only when it strictly contains token segments,
    // e.g. a whole contract clause): a clause-wide diagnostic span then
    // encloses to the clause, while token spans still pick the token.
    {
      const chunkSegs = segments.slice(chunkSegStart);
      const firstPart0 = parts[0] ?? "";
      const lastPart0 = parts[parts.length - 1] ?? "";
      const gStartCol = firstPart0.search(/\S/);
      const genSpan0 = {
        startLine: firstGenLine,
        startCol: gStartCol >= 0 ? gStartCol + 1 : 1,
        endLine: firstGenLine + parts.length - 1,
        endCol: lastPart0.length + 1,
      };
      const strictlyContains = chunkSegs.some(
        (s) =>
          s.genLine > genSpan0.startLine ||
          (s.genLine === genSpan0.startLine && s.genCol > genSpan0.startCol) ||
          s.genEndLine < genSpan0.endLine ||
          (s.genEndLine === genSpan0.endLine && s.genEndCol < genSpan0.endCol),
      );
      if (chunkSegs.length > 0 && strictlyContains && c.contract === undefined && multiLine) {
        // Multi-line statement chunk: one chunk-range segment PER
        // generated line, sourced from that line's token segments, so a
        // diagnostic on a body line maps to the body line's source span
        // rather than the enclosing construct's first line. Inserted
        // before each generated line's first token segment (sorted).
        const rebuilt: typeof chunkSegs = [];
        let i = 0;
        while (i < chunkSegs.length) {
          const gl = chunkSegs[i]!.genLine;
          const lineSegs: typeof chunkSegs = [];
          while (i < chunkSegs.length && chunkSegs[i]!.genLine === gl) {
            lineSegs.push(chunkSegs[i]!);
            i++;
          }
          const partText = parts[gl - firstGenLine] ?? "";
          const firstNonWs = partText.search(/\S/);
          if (lineSegs.length > 1 && firstNonWs >= 0) {
            // Min/max over the line's token source spans: emission order
            // is not always source order, and the segment span must
            // never invert (end before start).
            let minSeg = lineSegs[0]!;
            let maxSeg = lineSegs[0]!;
            for (const s of lineSegs) {
              if (
                s.srcLine < minSeg.srcLine ||
                (s.srcLine === minSeg.srcLine && s.srcCol < minSeg.srcCol)
              )
                minSeg = s;
              if (
                s.srcEndLine > maxSeg.srcEndLine ||
                (s.srcEndLine === maxSeg.srcEndLine && s.srcEndCol > maxSeg.srcEndCol)
              )
                maxSeg = s;
            }
            rebuilt.push({
              genLine: gl,
              genCol: firstNonWs + 1,
              genEndLine: gl,
              genEndCol: partText.length + 1,
              srcLine: minSeg.srcLine,
              srcCol: minSeg.srcCol,
              srcEndLine: maxSeg.srcEndLine,
              srcEndCol: maxSeg.srcEndCol,
            });
          }
          rebuilt.push(...lineSegs);
        }
        segments.splice(chunkSegStart, chunkSegs.length, ...rebuilt);
      } else if (chunkSegs.length > 0 && strictlyContains) {
        const srcSpan0 = c.contract
          ? c.contract.srcSpan
          : {
              startLine: c.src,
              startCol: Math.min(...chunkSegs.map((s) => s.srcCol)),
              endLine: c.src,
              endCol: Math.max(...chunkSegs.map((s) => s.srcEndCol)),
            };
        segments.splice(chunkSegStart, 0, {
          genLine: genSpan0.startLine,
          genCol: genSpan0.startCol,
          genEndLine: genSpan0.endLine,
          genEndCol: genSpan0.endCol,
          srcLine: srcSpan0.startLine,
          srcCol: srcSpan0.startCol,
          srcEndLine: srcSpan0.endLine,
          srcEndCol: srcSpan0.endCol,
        });
      }
    }
    if (c.contract) {
      linkSeq++;
      const firstPart = parts[0] ?? "";
      const lastPart = parts[parts.length - 1] ?? "";
      const firstNonWs = firstPart.search(/\S/);
      contractLinks.push({
        id: `contract-${linkSeq}`,
        kind: c.contract.kind,
        srcSpan: c.contract.srcSpan,
        genSpan: {
          startLine: firstGenLine,
          startCol: firstNonWs >= 0 ? firstNonWs + 1 : 1,
          endLine: firstGenLine + parts.length - 1,
          endCol: lastPart.length + 1,
        },
      });
    }
  }
  return {
    code: lines.join("\n") + "\n",
    lineMap,
    segments,
    contractLinks,
    warnings: emitter.warnings,
  };
}

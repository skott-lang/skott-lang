// Small AST for the Skott spike subset. `line` is the 1-based .skott line,
// carried through to the emitter so it can write the .rt -> .skott line map.
export type TypeNode =
  | { k: "named"; path: string[]; args: TypeNode[]; line: number }
  | { k: "borrow"; mut: boolean; lifetime: string | null; inner: TypeNode; line: number }
  | { k: "tuple"; elems: TypeNode[]; line: number }
  | { k: "array"; inner: TypeNode; len: string | null; line: number }
  | { k: "dyn"; inner: TypeNode; line: number }
  | { k: "lifetime"; v: string; line: number }
  | { k: "num"; v: string; line: number };

export type ReceiverKind = "shared" | "mut" | "owned" | "none";

export interface Param {
  name: string;
  ty: TypeNode | null; // null for a bare receiver
  isReceiver: boolean;
  receiver: ReceiverKind;
  lifetime: string | null;
  mutable: boolean;
  line: number;
  /** Which surface spelling introduced a receiver param (alias policy). */
  receiverSpelling?: "plain-this" | "in-this" | undefined;
  col?: number | undefined;
}

export interface Contract {
  kind: "requires" | "ensures";
  name: string | null;
  expr: Expr;
  line: number;
  /** 1-based UTF-16 column of the `requires`/`ensures` keyword. */
  col?: number | undefined;
  /** 1-based line of the last token of the clause (before `;`). */
  endLine?: number | undefined;
  /** Exclusive end column of the clause's last token. */
  endCol?: number | undefined;
}

export interface FnDecl {
  k: "fn";
  attrs: string[];
  isPub: boolean;
  isTotal: boolean;
  name: string;
  generics: string | null; // raw inner text of <...>
  params: Param[];
  receiver: ReceiverKind | null; // filled from implicit rules for methods
  receiverLifetime: string | null;
  ret: TypeNode | null;
  /** Raw `where` bounds text (without the keyword), e.g. "T: Copy + Default". */
  whereClause: string | null;
  contracts: Contract[];
  body: Stmt[] | null; // null = declaration without body (traits)
  line: number;
}

export type Item =
  | FnDecl
  | {
      k: "record";
      attrs: string[];
      isPub: boolean;
      name: string;
      generics: string | null;
      fields: { name: string; ty: TypeNode; line: number }[] | null;
      tupleFields: TypeNode[] | null;
      line: number;
    }
  | {
      k: "enum";
      attrs: string[];
      isPub: boolean;
      name: string;
      generics: string | null;
      variants: Variant[];
      line: number;
    }
  | {
      k: "trait";
      attrs: string[];
      isPub: boolean;
      name: string;
      generics: string | null;
      supers: string | null;
      items: Item[];
      line: number;
    }
  | {
      k: "impl";
      generics: string | null;
      head: TypeNode;
      traitPath: TypeNode | null;
      whereClause: string | null;
      items: Item[];
      line: number;
    }
  | {
      k: "alias";
      attrs: string[];
      isPub: boolean;
      name: string;
      generics: string | null;
      ty: TypeNode;
      line: number;
    }
  | { k: "assocType"; name: string; ty: TypeNode; line: number }
  | {
      k: "const";
      attrs: string[];
      isPub: boolean;
      name: string;
      ty: TypeNode | null;
      value: Expr;
      line: number;
    }
  | { k: "use"; text: string; line: number }
  | {
      k: "rtImport";
      path: string;
      line: number;
    }
  | {
      k: "rtBlock";
      body: string;
      line: number;
      srcSpan: { startLine: number; startCol: number; endLine: number; endCol: number };
    }
  | {
      k: "mod";
      attrs: string[];
      isPub: boolean;
      name: string;
      items: Item[] | null;
      line: number;
      /** `namespace X;` file-scoped form (rest of file nests inside). */
      fileScoped?: boolean | undefined;
    }
  | { k: "innerAttr"; text: string; line: number };

export interface Variant {
  name: string;
  kind: "unit" | "tuple" | "struct";
  fields: TypeNode[]; // tuple
  structFields: { name: string; ty: TypeNode; line: number }[]; // struct
  line: number;
}

export type Stmt =
  | {
      k: "let";
      mutable: boolean;
      pattern: Pattern;
      ty: TypeNode | null;
      value: Expr | null;
      elseBody: Stmt[] | null;
      line: number;
    }
  | {
      k: "rtBlock";
      body: string;
      line: number;
      srcSpan: { startLine: number; startCol: number; endLine: number; endCol: number };
    }
  | { k: "expr"; expr: Expr; semi: boolean; line: number }
  | { k: "return"; value: Expr | null; line: number }
  | { k: "break"; label: string | null; line: number }
  | { k: "continue"; label: string | null; line: number }
  | { k: "empty"; line: number };

export type Pattern =
  | { k: "ident"; name: string; mutable: boolean; line: number }
  | { k: "wildcard"; line: number }
  | { k: "literal"; v: string; tokKind: string; line: number }
  | { k: "range"; lo: string; hi: string; inclusive: boolean; line: number }
  | { k: "tuple"; elems: Pattern[]; line: number }
  | { k: "slice"; elems: Pattern[]; line: number }
  | { k: "ref"; inner: Pattern; mutable: boolean; line: number }
  | { k: "tupleOr"; elems: Pattern[]; line: number }
  | {
      k: "path";
      path: string[];
      args: Pattern[] | null;
      structFields: { name: string; pattern: Pattern | null; line: number }[] | null;
      line: number;
    };

export type Expr =
  | { k: "lit"; v: string; tokKind: string; line: number }
  | { k: "ident"; name: string; line: number }
  | { k: "path"; segs: string[]; turbofish: string | null; line: number }
  | { k: "binary"; op: string; left: Expr; right: Expr; line: number }
  | { k: "unary"; op: string; expr: Expr; line: number }
  | { k: "cast"; expr: Expr; ty: TypeNode; line: number }
  | { k: "call"; callee: Expr; args: Expr[]; line: number }
  | {
      k: "methodCall";
      obj: Expr;
      name: string;
      turbofish: string | null;
      args: Expr[];
      line: number;
    }
  | { k: "field"; obj: Expr; name: string; line: number }
  | { k: "index"; obj: Expr; idx: Expr; line: number }
  | { k: "try"; expr: Expr; line: number }
  | { k: "tuple"; elems: Expr[]; line: number }
  | { k: "array"; elems: Expr[]; repeatLen: Expr | null; line: number }
  | {
      k: "structLit";
      path: string[];
      fields: { name: string; value: Expr | null; line: number }[];
      line: number;
    }
  | {
      k: "macro";
      name: string;
      delims: [string, string];
      tokens: { t: string; v: string; line: number; col: number }[];
      line: number;
    }
  | {
      k: "rtBlock";
      body: string;
      line: number;
      /** 1-based column of the `rt` keyword (for coded rt-position errors). */
      col?: number;
      srcSpan: { startLine: number; startCol: number; endLine: number; endCol: number };
    }
  | { k: "block"; stmts: Stmt[]; line: number }
  | { k: "if"; cond: Expr; thenBody: Stmt[]; elseBody: Stmt[] | Expr | null; line: number }
  | {
      k: "ifLet";
      pattern: Pattern;
      value: Expr;
      thenBody: Stmt[];
      elseBody: Stmt[] | Expr | null;
      line: number;
    }
  | { k: "while"; cond: Expr; body: Stmt[]; line: number }
  | { k: "whileLet"; pattern: Pattern; value: Expr; body: Stmt[]; line: number }
  | { k: "loop"; body: Stmt[]; line: number }
  | { k: "for"; pattern: Pattern; iter: Expr; body: Stmt[]; line: number }
  | {
      k: "match";
      scrut: Expr;
      arms: { pattern: Pattern; guard: Expr | null; body: Expr | Stmt[]; line: number }[];
      line: number;
    }
  | {
      k: "closure";
      params: { name: string; pattern: Pattern }[];
      body: Expr | Stmt[];
      line: number;
    }
  | { k: "return"; value: Expr | null; line: number }
  | { k: "range"; lo: Expr | null; hi: Expr | null; inclusive: boolean; line: number }
  | { k: "paren"; expr: Expr; line: number };

export interface FileAst {
  items: Item[];
}

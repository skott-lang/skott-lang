# Grammar coverage (grammar-v1)

Generated from the `PRODUCTIONS` registry in `packages/transpiler/src/parser.ts`
by `pnpm --filter transpiler gen-table`. Do not edit by hand: CI regenerates
and diffs this file, so a stale table fails the build.

Productions: 48 (one row per registry entry; alias spellings are surface-grammar productions in their own rows).

The subset in this table is frozen per benchmark release (tagged `grammar-v1`):
later changes require a new tag and a CHANGELOG line (E02-S03 AC4, E02-S12 AC2).

Status: `lowered` = Skott spelling lowers to the Rattle form; `passthrough` =
accepted and emitted as written; `rejected` = raises a `SKOTT-Txxx` diagnostic
with a span (alias policy, E02-S03 AC2).

| Production | Status | Syntax | Notes |
| --- | --- | --- | --- |
| `parseFile` | lowered | `file := item*` | Top level items in source order. |
| `parseAttrs` | passthrough | `#![...] / #[...]` | Attributes emitted verbatim. |
| `parseItem` | lowered | `item := pub? (namespace \| mod \| using \| record \| enum \| trait \| impl \| const \| type \| fn)` | Dispatches on the leading keyword; unknown items are a parse error. |
| `parseItemList` | lowered | `items until '}'` | Module bodies. |
| `parseUsePath` | lowered | `using a::b::{c, d};` | Emits Rust `use` with the leading namespace snake-cased. |
| `parseRecord` | lowered | `record Name<T> { f: T, ... } / record Name(T, ...); / record Name {}` | Emits `struct`; an empty field list is a unit struct (`struct Name;`). Fields snake-cased. |
| `parseEnum` | lowered | `enum Name { V, V(T), V { f: T } }` | Variants keep PascalCase; struct-variant fields snake-cased. |
| `parseTrait` | lowered | `trait Name<T>: Supers { ... }` | Super-trait bounds pass through raw. |
| `parseImpl` | lowered | `impl<T> Head { ... } / impl<T> Trait for Head where ... { ... }` | Inline impl bounds stay inline, except a bound carrying an associated-type binding (`Mul<Output = T>`) which lowers to a `where` clause; a written `where` passes through. Associated types keep `type X = T;`. |
| `parseWhereClause` | passthrough | `where T: Bound + Bound2` | Bounds captured raw up to the body block and emitted verbatim. |
| `tryParseFn` | lowered | `(pub)? (total\|partial\|static\|mut\|own)* fn Name<T>(params): Ret requires/ensures ... { }` | `total` emits #[total]; `mut fn` = &mut self; implicit method receiver = &self; `static fn` = no receiver; `own fn Name(this, ...)` = owned self (`mut self` when the body mutates through this). Contracts lower per docs/contract-subset.md. An iterator factory (`fn CollatzChain(..): Collatz` building a Collatz that implements Iterator) emits as `fn collatz(..) -> impl Iterator<Item = ..>` with call sites renamed — skipped when the target name collides with an existing declaration in the file. |
| `parseParam` | lowered | `(in\|ref)? (mut)? name: Type` | `in T` = &T, `ref T` = &mut T; lifetimes retained. Receiver spellings: see alias rows. A receiver spelling in any position but first (or on a free fn) is rejected SKOTT-T110/T111/T114 with a span. |
| `parseType` | lowered | `Type := path<args> \| (tuple) \| [T] \| [T; len] \| dyn T \| in T \| ref T` | Array lengths may be identifiers or numeric literals. Numeric consts used only as lengths are inlined and their declarations dropped. A complex type used (>=3x) only as whole parameter/let types under one binding name factors into a synthesised `type Name = ...;` alias — skipped when that name already denotes a declared type in the file. |
| `parseTypeArg` | lowered | `generic argument (type \| lifetime \| number)` | Associated bindings (Item = T) pass through the type parser. |
| `parseBlock` | lowered | `{ stmt* }` |  |
| `parseStmt` | lowered | `let (mut)? pat (: Type)? (= expr)? (else block)?; \| return expr?; \| break/continue; \| expr;?` | `break <value>` is outside the subset and rejected. A typed let feeding a sole-argument `println!("{}", x)` inlines its value into the macro and drops the let — only when the binding has no other use in any remaining statement (whole-scope use count is exactly that one macro argument). |
| `parseExpr` | lowered | `assignment expression` | Entry point delegating to parseAssign. |
| `parseAssign` | lowered | `expr (:= \| += \| -= \| *= \| /= \| %= \| <<= \| >>=) expr` | Right-associative. |
| `parseRange` | lowered | `lo..hi \| lo..=hi \| ..hi \| lo..` | Leading-elision ranges (`..hi`) pass through; an index range starting at literal 0 elides the 0 (s[0..n] -> s[..n]). |
| `parseBinary` | lowered | `Pratt binary operators incl. `as` casts` | Contract clauses remap &&/\|\|/==/<=/>= to AnTT operators at emit time. |
| `parseUnary` | lowered | `(- \| ! \| *) expr \| (in\|ref) expr` | `in e` = &e, `ref e` = &mut e. |
| `parsePostfix` | lowered | `expr (call \| index \| ? \| .field \| .method(args) \| .Method<args>(args))` | Turbofish with or without `::`. Method/field names snake-cased. |
| `tryParseClosureParen` | lowered | `(a, b) => body` | Speculative: only a parenthesised bare-name list followed by `=>` is a closure. Dereferences of a closure parameter in the body hoist onto the emitted Rust pattern ((n) => f[*n] emits \|&n\| f[n]; **x likewise becomes &&x). A single-parameter closure whose whole body is `param.<n>`, let-bound through a tuple pattern, destructures from that pattern: `let (a, b) = xs.MaxByKey((p) => p.1)` emits `\|&(_, b)\| b`. |
| `parsePrimary` | lowered | `literals \| paths \| tuples \| arrays \| [elem; len] \| struct literals \| macros \| if/while/for/loop/block \| closures` | Array repeat `[elem; len]` lowers verbatim (declared const lengths keep their declared spelling). Macros are captured as balanced token runs and re-emitted with the casing/borrow token rewrite. `this`/PascalCase fields and free functions snake-case at emit time. Struct-update elision: identity fields of the enclosing impl self type (`Pos { Row: this.Row - 1, Col: this.Col }` inside `impl Pos`) collapse to `..self`. |
| `parseIf` | lowered | `if (let pat = expr)? { } (else (if \| { }))?` | Emits Rust if / if let. |
| `parseMatch` | lowered | `switch (expr) { pat (if guard)? => body, ... }` | Emits Rust `match`; guards and or-patterns supported. |
| `parsePattern` | lowered | `ident \| _ \| literal/range \| (tuple) \| [slice] \| &pat \| Path(args) \| Path { fields } \| a \| b` | `mut pat` and `ref pat` bind mutably. |
| `parseSource` | lowered | `whole file` | Public entry point: lex + parseFile. |
| `alias:match` | passthrough | `match expr { ... }` | Rust `match` spelling accepted as-is (emits `match`); the native Skott spelling is `switch`. SKOTT-T101 reserved, unused. |
| `alias:pipe-closure` | rejected | `\|a, b\| body` | SKOTT-T102 with span; write `(a, b) => body`. |
| `alias:amp-type` | rejected | `&T / &mut T (types and parameters)` | SKOTT-T103 with span; write `in T` / `ref T`. `&pat` patterns and `&e` borrow expressions are not this alias. |
| `alias:arrow-return` | rejected | `fn f(...) -> T` | SKOTT-T104 with span; write `): T`. |
| `alias:struct` | rejected | `struct Name { ... }` | SKOTT-T105 with span; write `record`. |
| `alias:use` | rejected | `use a::b;` | SKOTT-T106 with span; write `using`. |
| `alias:owned-receiver-bare-this` | rejected | `fn f(this, ...)` | SKOTT-T110 with span; the one owned form is `own fn Name(this, ...)`. |
| `alias:owned-receiver-own-without-this` | rejected | `own fn f(...)` | SKOTT-T111 with span; `own fn` requires the explicit `(this, ...)` receiver parameter, and is only valid inside an impl or trait (a free `own fn` is rejected). |
| `alias:receiver-rust-self` | rejected | `(self) / (&self) / (&mut self) / (mut self) / (&this)` | SKOTT-T112 with span; receivers are implicit, `mut fn`, `static fn`, or `own fn Name(this, ...)`. |
| `alias:receiver-ref-this` | rejected | `(ref this)` | SKOTT-T113 with span; write `mut fn Name(...)`. |
| `alias:receiver-mut-static-this` | rejected | `mut fn f(this) / static fn f(this) / free mut fn` | SKOTT-T114 with span; `mut fn`/`static fn` take no receiver parameter, and `mut fn` outside an impl/trait is rejected (no self to borrow). |
| `contract-rejected:quantifier` | rejected | `contract clause with a quantifier: ∀ x … / ∃ x … / (j : ℕ) → …` | SKOTT-T010 with span (docs/contract-subset.md row 6, Quantifiers). The frozen subset has no quantifier surface syntax. |
| `contract-rejected:self-field-model` | rejected | `impl Model for T { … } / ensures … self.… (model meaning)` | SKOTT-T011 with span (docs/contract-subset.md row 2, self.field model meaning). No impl Model/ghost surface; write the plain field this.Field. |
| `contract-rejected:and-spelling` | rejected | `contract clause using ∧` | SKOTT-T012 with span (docs/contract-subset.md row 4, × vs ∧). Write &&, which lowers to ×. |
| `contract-rejected:bare-bool` | rejected | `requires/ensures <bare Bool identifier or true/false>;` | SKOTT-T013 with span (docs/contract-subset.md row 3, Bool vs ≡ true). Bare Bool is not a proposition; write result == true. |
| `alias:receiver-in-this` | passthrough | `(in 'a this)` | Shared receiver with a named lifetime, emitted as `&'a self`; kept because the lifetime is load-bearing. The unadorned `(in this)` also passes through as &self. |
| `parseRtBlock` | passthrough | `rt { ... }` | Escape hatch (E02-S04 AC2): the lexer masks the body before lexing (brace matching respects strings, char literals and comments), so raw Rattle/AnTT symbols never reach the Skott lexer; body emitted byte-verbatim into .rt — mapped as ONE SourceMapV1 segment at item and statement level, and inline with token-aligned segments at expression level; an unterminated block is SKOTT-T002 with span. Supported at item level (top level, mod/impl/trait bodies), as a statement, and as an expression; in any other position (type, array-length type, pattern, macro tokens, raw captures, contract requires/ensures expressions, field access on rt{}) it is SKOTT-T004 — a masked body is never silently dropped (parser guard). |
| `parseRtImport` | passthrough | `using "file.rt";` | Escape hatch (E02-S04 AC2): a quoted .rt path is accepted as an import, emitted as a plain `mod <stem>;`, and the driver (transpileToFiles/CLI) stages the .rt file flattened to `<stem>.rt` next to the generated output so the build sees it; never transpiled. A non-.rt quoted path is a parse error. |
| `namespace:file-scoped` | lowered | `namespace X;` | E02-S04 AC3: allowed only as the first top-level item of a file — the rest of the file nests inside an emitted `mod x { ... }` wrapper (empty `mod x {}` when nothing follows); never dropped silently. A second file-scoped namespace, or one inside a mod/block, is SKOTT-T003 with span. `namespace X { ... }` emits the same wrapper directly. |
| `alias:break-value` | rejected | `break <value>; / continue <value>;` | SKOTT-T001 with span (E02-S04 AC1); use a let binding and bare `break;` / `continue;`. |

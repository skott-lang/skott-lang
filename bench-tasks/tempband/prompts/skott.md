<!-- BEGIN TASK -->
Write a CLI program named `tempband` that reads temperature readings from standard input, one decimal integer per line, and prints exactly one line: `freezing=N cold=N cool=N warm=N hot=N invalid=N`. A valid reading is a non-empty run of decimal digits (one trailing carriage return ignored, leading zeros accepted) whose value fits in u32; bands are freezing below 10, cold 10 to 19, cool 20 to 26, warm 27 to 32, and hot 33 or above. Empty lines, lines containing any non-digit byte, and values above 4294967295 are invalid and only increase the invalid count. The final line counts even without a trailing newline, and a trailing newline at end of input does not add an empty line. Exit 0 on success and 2 when stdin cannot be read.
<!-- END TASK -->
<!-- BEGIN GUIDE -->
# Skott syntax guide (generated)

Generated from `docs/grammar-coverage.md` (the `skott_explain_syntax`
source table, grammar-v1) by `scripts/gen-skott-guide.ts`. Frozen for
the benchmark: a size change needs a new tag (bench-tasks/PREREG.md).
One entry per grammar production, in table order.

## parseFile [lowered]

Syntax: `file := item*`

Top level items in source order.

## parseAttrs [passthrough]

Syntax: `#![...] / #[...]`

Attributes emitted verbatim.

## parseItem [lowered]

Syntax: `item := pub? (namespace \| mod \| using \| record \| enum \| trait \| impl \| const \| type \| fn)`

Dispatches on the leading keyword; unknown items are a parse error.

## parseItemList [lowered]

Syntax: `items until '}'`

Module bodies.

## parseUsePath [lowered]

Syntax: `using a::b::{c, d};`

Emits Rust `use` with the leading namespace snake-cased.

## parseRecord [lowered]

Syntax: `record Name<T> { f: T, ... } / record Name(T, ...); / record Name {}`

Emits `struct`; an empty field list is a unit struct (`struct Name;`). Fields snake-cased.

## parseEnum [lowered]

Syntax: `enum Name { V, V(T), V { f: T } }`

Variants keep PascalCase; struct-variant fields snake-cased.

## parseTrait [lowered]

Syntax: `trait Name<T>: Supers { ... }`

Super-trait bounds pass through raw.

## parseImpl [lowered]

Syntax: `impl<T> Head { ... } / impl<T> Trait for Head where ... { ... }`

Inline impl bounds stay inline, except a bound carrying an associated-type binding (`Mul<Output = T>`) which lowers to a `where` clause; a written `where` passes through. Associated types keep `type X = T;`.

## parseWhereClause [passthrough]

Syntax: `where T: Bound + Bound2`

Bounds captured raw up to the body block and emitted verbatim.

## tryParseFn [lowered]

Syntax: `(pub)? (total\|partial\|static\|mut\|own)* fn Name<T>(params): Ret requires/ensures ... { }`

`total` emits #[total]; `mut fn` = &mut self; implicit method receiver = &self; `static fn` = no receiver; `own fn Name(this, ...)` = owned self (`mut self` when the body mutates through this). Contracts lower per docs/contract-subset.md. An iterator factory (`fn CollatzChain(..): Collatz` building a Collatz that implements Iterator) emits as `fn collatz(..) -> impl Iterator<Item = ..>` with call sites renamed — skipped when the target name collides with an existing declaration in the file.

## parseParam [lowered]

Syntax: `(in\|ref)? (mut)? name: Type`

`in T` = &T, `ref T` = &mut T; lifetimes retained. Receiver spellings: see alias rows. A receiver spelling in any position but first (or on a free fn) is rejected SKOTT-T110/T111/T114 with a span.

## parseType [lowered]

Syntax: `Type := path<args> \| (tuple) \| [T] \| [T; len] \| dyn T \| in T \| ref T`

Array lengths may be identifiers or numeric literals. Numeric consts used only as lengths are inlined and their declarations dropped. A complex type used (>=3x) only as whole parameter/let types under one binding name factors into a synthesised `type Name = ...;` alias — skipped when that name already denotes a declared type in the file.

## parseTypeArg [lowered]

Syntax: `generic argument (type \| lifetime \| number)`

Associated bindings (Item = T) pass through the type parser.

## parseBlock [lowered]

Syntax: `{ stmt* }`



## parseStmt [lowered]

Syntax: `let (mut)? pat (: Type)? (= expr)? (else block)?; \| return expr?; \| break/continue; \| expr;?`

`break <value>` is outside the subset and rejected. A typed let feeding a sole-argument `println!("{}", x)` inlines its value into the macro and drops the let — only when the binding has no other use in any remaining statement (whole-scope use count is exactly that one macro argument).

## parseExpr [lowered]

Syntax: `assignment expression`

Entry point delegating to parseAssign.

## parseAssign [lowered]

Syntax: `expr (:= \| += \| -= \| *= \| /= \| %= \| <<= \| >>=) expr`

Right-associative.

## parseRange [lowered]

Syntax: `lo..hi \| lo..=hi \| ..hi \| lo..`

Leading-elision ranges (`..hi`) pass through; an index range starting at literal 0 elides the 0 (s[0..n] -> s[..n]).

## parseBinary [lowered]

Syntax: `Pratt binary operators incl. `as` casts`

Contract clauses remap &&/\ | \ | /==/<=/>= to AnTT operators at emit time.

## parseUnary [lowered]

Syntax: `(- \| ! \| *) expr \| (in\|ref) expr`

`in e` = &e, `ref e` = &mut e.

## parsePostfix [lowered]

Syntax: `expr (call \| index \| ? \| .field \| .method(args) \| .Method<args>(args))`

Turbofish with or without `::`. Method/field names snake-cased.

## tryParseClosureParen [lowered]

Syntax: `(a, b) => body`

Speculative: only a parenthesised bare-name list followed by `=>` is a closure. Dereferences of a closure parameter in the body hoist onto the emitted Rust pattern ((n) => f[*n] emits \ | &n\ | f[n]; **x likewise becomes &&x). A single-parameter closure whose whole body is `param.<n>`, let-bound through a tuple pattern, destructures from that pattern: `let (a, b) = xs.MaxByKey((p) => p.1)` emits `\|&(_, b)\| b`.

## parsePrimary [lowered]

Syntax: `literals \| paths \| tuples \| arrays \| [elem; len] \| struct literals \| macros \| if/while/for/loop/block \| closures`

Array repeat `[elem; len]` lowers verbatim (declared const lengths keep their declared spelling). Macros are captured as balanced token runs and re-emitted with the casing/borrow token rewrite. `this`/PascalCase fields and free functions snake-case at emit time. Struct-update elision: identity fields of the enclosing impl self type (`Pos { Row: this.Row - 1, Col: this.Col }` inside `impl Pos`) collapse to `..self`.

## parseIf [lowered]

Syntax: `if (let pat = expr)? { } (else (if \| { }))?`

Emits Rust if / if let.

## parseMatch [lowered]

Syntax: `switch (expr) { pat (if guard)? => body, ... }`

Emits Rust `match`; guards and or-patterns supported.

## parsePattern [lowered]

Syntax: `ident \| _ \| literal/range \| (tuple) \| [slice] \| &pat \| Path(args) \| Path { fields } \| a \| b`

`mut pat` and `ref pat` bind mutably.

## parseSource [lowered]

Syntax: `whole file`

Public entry point: lex + parseFile.

## alias:match [passthrough]

Syntax: `match expr { ... }`

Rust `match` spelling accepted as-is (emits `match`); the native Skott spelling is `switch`. SKOTT-T101 reserved, unused.

## alias:pipe-closure [rejected]

Syntax: `\|a, b\| body`

SKOTT-T102 with span; write `(a, b) => body`.

## alias:amp-type [rejected]

Syntax: `&T / &mut T (types and parameters)`

SKOTT-T103 with span; write `in T` / `ref T`. `&pat` patterns and `&e` borrow expressions are not this alias.

## alias:arrow-return [rejected]

Syntax: `fn f(...) -> T`

SKOTT-T104 with span; write `): T`.

## alias:struct [rejected]

Syntax: `struct Name { ... }`

SKOTT-T105 with span; write `record`.

## alias:use [rejected]

Syntax: `use a::b;`

SKOTT-T106 with span; write `using`.

## alias:owned-receiver-bare-this [rejected]

Syntax: `fn f(this, ...)`

SKOTT-T110 with span; the one owned form is `own fn Name(this, ...)`.

## alias:owned-receiver-own-without-this [rejected]

Syntax: `own fn f(...)`

SKOTT-T111 with span; `own fn` requires the explicit `(this, ...)` receiver parameter, and is only valid inside an impl or trait (a free `own fn` is rejected).

## alias:receiver-rust-self [rejected]

Syntax: `(self) / (&self) / (&mut self) / (mut self) / (&this)`

SKOTT-T112 with span; receivers are implicit, `mut fn`, `static fn`, or `own fn Name(this, ...)`.

## alias:receiver-ref-this [rejected]

Syntax: `(ref this)`

SKOTT-T113 with span; write `mut fn Name(...)`.

## alias:receiver-mut-static-this [rejected]

Syntax: `mut fn f(this) / static fn f(this) / free mut fn`

SKOTT-T114 with span; `mut fn`/`static fn` take no receiver parameter, and `mut fn` outside an impl/trait is rejected (no self to borrow).

## contract-rejected:quantifier [rejected]

Syntax: `contract clause with a quantifier: ∀ x … / ∃ x … / (j : ℕ) → …`

SKOTT-T010 with span (docs/contract-subset.md row 6, Quantifiers). The frozen subset has no quantifier surface syntax.

## contract-rejected:self-field-model [rejected]

Syntax: `impl Model for T { … } / ensures … self.… (model meaning)`

SKOTT-T011 with span (docs/contract-subset.md row 2, self.field model meaning). No impl Model/ghost surface; write the plain field this.Field.

## contract-rejected:and-spelling [rejected]

Syntax: `contract clause using ∧`

SKOTT-T012 with span (docs/contract-subset.md row 4, × vs ∧). Write &&, which lowers to ×.

## contract-rejected:bare-bool [rejected]

Syntax: `requires/ensures <bare Bool identifier or true/false>;`

SKOTT-T013 with span (docs/contract-subset.md row 3, Bool vs ≡ true). Bare Bool is not a proposition; write result == true.

## alias:receiver-in-this [passthrough]

Syntax: `(in 'a this)`

Shared receiver with a named lifetime, emitted as `&'a self`; kept because the lifetime is load-bearing. The unadorned `(in this)` also passes through as &self.

## parseRtBlock [passthrough]

Syntax: `rt { ... }`

Escape hatch (E02-S04 AC2): the lexer masks the body before lexing (brace matching respects strings, char literals and comments), so raw Rattle/AnTT symbols never reach the Skott lexer; body emitted byte-verbatim into .rt — mapped as ONE SourceMapV1 segment at item and statement level, and inline with token-aligned segments at expression level; an unterminated block is SKOTT-T002 with span. Supported at item level (top level, mod/impl/trait bodies), as a statement, and as an expression; in any other position (type, array-length type, pattern, macro tokens, raw captures, contract requires/ensures expressions, field access on rt{}) it is SKOTT-T004 — a masked body is never silently dropped (parser guard).

## parseRtImport [passthrough]

Syntax: `using "file.rt";`

Escape hatch (E02-S04 AC2): a quoted .rt path is accepted as an import, emitted as a plain `mod <stem>;`, and the driver (transpileToFiles/CLI) stages the .rt file flattened to `<stem>.rt` next to the generated output so the build sees it; never transpiled. A non-.rt quoted path is a parse error.

## namespace:file-scoped [lowered]

Syntax: `namespace X;`

E02-S04 AC3: allowed only as the first top-level item of a file — the rest of the file nests inside an emitted `mod x { ... }` wrapper (empty `mod x {}` when nothing follows); never dropped silently. A second file-scoped namespace, or one inside a mod/block, is SKOTT-T003 with span. `namespace X { ... }` emits the same wrapper directly.

## alias:break-value [rejected]

Syntax: `break <value>; / continue <value>;`

SKOTT-T001 with span (E02-S04 AC1); use a let binding and bare `break;` / `continue;`.
<!-- END GUIDE -->
<!-- BEGIN CONTRACT -->
// Frozen contract attachment for tempband (skott arm). Read-only:
// do not edit. Signatures only; bodies are the agent's task.
// Clause ids C1-C7 are shared across the skott, rt and verus
// contract files of this task.

// C1: the band index never exceeds 4.
// C2: a value is below 10 exactly when its band is 0.
// C3: a value is below 20 exactly when its band is at most 1.
// C4: a value is below 27 exactly when its band is at most 2.
// C5: a value is below 33 exactly when its band is at most 3.
// C6: a value is at least 33 exactly when its band is 4.
// C7: the line parse is the exact decimal fold: the value is the
//     running decimal accumulator pinned at 4294967295 from the
//     first digit that would cross the u32 ceiling, and ok is
//     false from that digit on (and on any non-digit).

pub total fn BandOf(v: u32): u32
  ensures c1: result <= 4;
  ensures c2: ((v >= 10) || result == 0) && ((result != 0) || v < 10);
  ensures c3: ((v >= 20) || result <= 1) && ((result > 1) || v < 20);
  ensures c4: ((v >= 27) || result <= 2) && ((result > 2) || v < 27);
  ensures c5: ((v >= 33) || result <= 3) && ((result > 3) || v < 33);
  ensures c6: ((v < 33) || result == 4) && ((result != 4) || 33 <= v);

pub total fn ReadTemp(line: in [u8]): (u32, bool)
  ensures c7: result.0 == (specs.reading now(line)).0 && result.1 == (specs.reading now(line)).1;
<!-- END CONTRACT -->

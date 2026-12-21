// Unit tests for the E02-S03 AC5 lowerings (each asserts emitted .rt text
// for a construct the spike lacked, with a non-default shape).
import { test } from "node:test";
import assert from "node:assert/strict";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import { emit } from "../src/emitter.ts";
import { parseSource } from "../src/parser.ts";
import type { FileAst } from "../src/ast.ts";

const rt = (src: string): string =>
  transpile(src, { file: "constructs.skott", edition: SUPPORTED_EDITION }).rt;

test("construct: array repeat and literal array length", () => {
  const code = rt("fn main(): [i64; 3] { [7; 3] }");
  assert.match(code, /-> \[i64; 3\]/);
  assert.ok(code.includes("\n    [7; 3]\n"), code);
});

test("construct: nested array repeat keeps named length consts used as values", () => {
  const src = [
    "const WIDTH: usize = 8;",
    "const HEIGHT: usize = 6;",
    "fn main(): [[bool; WIDTH]; HEIGHT] { [[false; WIDTH]; HEIGHT] }",
  ].join("\n");
  const code = rt(src);
  assert.match(code, /const WIDTH: usize = 8;/);
  assert.match(code, /\[\[false; WIDTH\]; HEIGHT\]/);
});

test("construct: numeric length-only const inlines and its declaration drops", () => {
  const src = [
    "const DIRS: usize = 4;",
    "record Pos { Row: usize }",
    "fn main(): [Pos; DIRS] { [Pos { Row: 0 }] }",
  ].join("\n");
  const code = rt(src);
  assert.match(code, /-> \[Pos; 4\]/);
  assert.doesNotMatch(code, /const DIRS/);
});

test("construct: unit struct record emits unit struct and bare value", () => {
  const code = rt("record Asleep {}\nfn main() { let a = Asleep {}; }");
  assert.match(code, /struct Asleep;/);
  assert.match(code, /let a = Asleep;/);
  assert.doesNotMatch(code, /Asleep \{ \}/);
});

test("construct: impl associated-binding bounds lower to where; plain bounds stay inline", () => {
  const complex = rt("record M<T> { V: T }\nimpl<T: Copy + Mul<Output = T>> M<T> {}");
  assert.match(complex, /impl<T> M<T> where T : Copy \+ Mul < Output = T >, \{/);
  const plain = rt("record Tree<T> { V: T }\nimpl<T: Ord> Tree<T> {}");
  assert.match(plain, /impl<T : Ord> Tree<T> \{/);
});

test("construct: written where clause passes through", () => {
  const code = rt("record M<T> { V: T }\nimpl<T> M<T> where T: Copy {}");
  assert.match(code, /impl<T> M<T> where T: Copy \{/);
});

test("construct: closure derefs hoist onto the pattern", () => {
  assert.match(rt("fn main() { xs.Filter((n) => is_prime[*n]); }"), /\|&n\| is_prime\[n\]/);
  assert.match(rt("fn main() { xs.Filter((alive) => **alive); }"), /\|&&alive\| alive/);
});

test("construct: closure param dereferenced as match scrutinee keeps plain pattern", () => {
  const code = rt("fn main() { xs.Map((square) => switch (*square) { _ => 1 }); }");
  assert.match(code, /\|square\| match square/);
});

test("construct: tuple-index closure destructures from the let pattern", () => {
  const code = rt("fn main() { let (start, length) = xs.MaxByKey((pair) => pair.1).Unwrap(); }");
  assert.ok(code.includes("|&(_, length)| length"), code);
});

test("construct: owned receiver mutates through this -> mut self; read-only -> self", () => {
  const mut = rt(
    "record R { Items: Vec<i64> }\nimpl R { own fn Push(this, x: i64): i64 { this.Items.Push(x); 0 } }",
  );
  assert.match(mut, /fn push\(mut self, x: i64\)/);
  const ro = rt("record R { F: i64 }\nimpl R { own fn Get(this): i64 { this.F } }");
  assert.match(ro, /fn get\(self\) -> i64/);
});

test("construct: index range from 0 elides; for-range from 0 keeps it; leading .. parses", () => {
  assert.match(rt("fn main() { s[0..colon].Len(); }"), /s\[\.\.colon\]/);
  assert.match(rt("fn main() { for i in 0..n { } }"), /for i in 0\.\.n/);
  assert.match(rt("fn main() { a[..10].Len(); }"), /a\[\.\.10\]/);
});

test("construct: struct-update elision for identity this fields", () => {
  const src = [
    "record Pos { Row: usize, Col: usize }",
    "impl Pos {",
    "  own fn Neighbors(this): [Pos; 4] { [Pos { Row: this.Row - 1, Col: this.Col }] }",
    "}",
  ].join("\n");
  assert.match(rt(src), /Pos \{ row: self\.row - 1, \.\.self \}/);
});

test("construct: type alias item parses and emits", () => {
  const code = rt("type Grid = Vec<Vec<char>>;\nfn main(grid: in Grid) {}");
  assert.match(code, /type Grid = Vec<Vec<char>>;/);
  assert.match(code, /fn main\(grid: &Grid\)/);
});

test("construct: repeated whole-type bindings synthesise an alias", () => {
  const src = [
    "fn Locate(grid: in Vec<Vec<char>>, target: char): i64 { 0 }",
    "fn Path(grid: in Vec<Vec<char>>): i64 { 0 }",
    "fn main() { let mut grid: Vec<Vec<char>> = Vec::New(); }",
  ].join("\n");
  const code = rt(src);
  assert.match(code, /type Grid = Vec<Vec<char>>;/);
  assert.match(code, /fn locate\(grid: &Grid, target: char\)/);
  assert.match(code, /let mut grid: Grid/);
});

test("construct: iterator factory fn renames and returns impl Iterator", () => {
  const src = [
    "record Collatz { Current: Option<u64> }",
    "impl Iterator for Collatz {",
    "  type Item = u64;",
    "  mut fn Next(): Option<Self::Item> { None }",
    "}",
    "fn CollatzChain(start: u64): Collatz { Collatz { Current: Some(start) } }",
    "fn main() { let c = CollatzChain(12); }",
  ].join("\n");
  const code = rt(src);
  assert.match(code, /fn collatz\(start: u64\) -> impl Iterator<Item = u64>/);
  assert.match(code, /= collatz\(12\);/);
});

test("construct: Self:: associated fn snake-cases", () => {
  const code = rt(
    "record M { V: i64 }\nimpl M { static fn Zeros(): M { M { V: 0 } } fn Build(): M { Self::Zeros() } }",
  );
  assert.match(code, /Self::zeros\(\)/);
});

test("construct: sole-argument println let inlines only in that shape", () => {
  const inlined = rt(
    'fn main() { let line: String = row.Iter().Collect<String>(); println!("{}", line); }',
  );
  assert.match(inlined, /println!\("\{\}", row\.iter\(\)\.collect::<String> \(\)\);/);
  assert.doesNotMatch(inlined, /let line/);
  const kept = rt('fn main() { let peak = recent.Peak().Expect("x"); println!("peak {}", peak); }');
  assert.match(kept, /let peak = recent\.peak\(\)\.expect\("x"\);/);
});

test("construct: println let with a second use keeps the let (no dangling ident)", () => {
  const code = rt(
    'fn main() { let line: String = row.Iter().Collect<String>(); println!("{}", line); println!("{}", line); }',
  );
  assert.match(code, /let line: String =/);
  assert.equal(code.match(/println!\("\{\}", line\);/g)?.length, 2, code);
  assert.doesNotMatch(code, /println!\("\{\}", row\./);
});

test("construct: synthesised alias name colliding with a declared type is skipped", () => {
  const src = [
    "type Grid = i64;",
    "fn Locate(grid: in Vec<Vec<char>>, target: char): i64 { 0 }",
    "fn Path(grid: in Vec<Vec<char>>): i64 { 0 }",
    "fn main() { let grid: Vec<Vec<char>> = Vec::New(); }",
  ].join("\n");
  const code = rt(src);
  assert.equal(code.match(/type Grid/g)?.length, 1, code);
  assert.match(code, /type Grid = i64;/);
  assert.match(code, /fn locate\(grid: &Vec<Vec<char>>/);
  assert.doesNotMatch(code, /&Grid/);
});

test("construct: second synthesis claiming an already-claimed alias name is skipped", () => {
  const src = [
    "fn A(grid: in Vec<Vec<char>>): i64 { 0 }",
    "fn B(grid: in Vec<Vec<char>>): i64 { 0 }",
    "fn C(grid: in Vec<Vec<char>>): i64 { 0 }",
    "fn D(grid: in Vec<Vec<i64>>): i64 { 0 }",
    "fn E(grid: in Vec<Vec<i64>>): i64 { 0 }",
    "fn F(grid: in Vec<Vec<i64>>): i64 { 0 }",
  ].join("\n");
  const code = rt(src);
  assert.equal(code.match(/type Grid/g)?.length, 1, code);
  assert.match(code, /fn d\(grid: &Vec<Vec<i64>>\)/);
});

test("construct: iterator factory rename colliding with an existing fn is skipped", () => {
  const src = [
    "record Collatz { Current: Option<u64> }",
    "impl Iterator for Collatz {",
    "  type Item = u64;",
    "  mut fn Next(): Option<Self::Item> { None }",
    "}",
    "fn Collatz(start: u64): i64 { 0 }",
    "fn CollatzChain(start: u64): Collatz { Collatz { Current: Some(start) } }",
    "fn main() { let c = CollatzChain(12); }",
  ].join("\n");
  const code = rt(src);
  assert.equal(code.match(/fn collatz\(/g)?.length, 1, code);
  assert.match(code, /fn collatz_chain\(start: u64\) -> Collatz/);
  assert.match(code, /= collatz_chain\(12\);/);
});

test("construct: single-letter const repeat length keeps declared spelling", () => {
  const code = rt("const N: usize = 3;\nfn f(): [i64; N] { [7; N] }");
  assert.match(code, /const N: usize = 3;/);
  assert.ok(code.includes("[7; N]"), code);
});

test("construct: where clause unterminated at EOF throws", () => {
  assert.throws(
    () => parseSource("record M<T> { V: T }\nimpl<T> M<T> where T: Copy"),
    /unterminated 'where' clause/,
  );
});

test("construct: array repeat with != 1 element throws", () => {
  assert.throws(() => parseSource("fn f(): [i64; 3] { [1, 2; 3] }"), /exactly one element/);
});

test("construct: println inline lex failure falls back to keeping the let", () => {
  // Hand-built AST: the let value emits text the lexer rejects (an
  // unterminated string), so the inline splice must fall back to ordinary
  // emission with the let kept.
  const ast: FileAst = {
    items: [
      {
        k: "fn",
        attrs: [],
        isPub: false,
        isTotal: false,
        name: "Main",
        generics: null,
        params: [],
        receiver: null,
        receiverLifetime: null,
        ret: null,
        whereClause: null,
        contracts: [],
        body: [
          {
            k: "let",
            mutable: false,
            pattern: { k: "ident", name: "bad", mutable: false, line: 1 },
            ty: { k: "named", path: ["String"], args: [], line: 1 },
            value: { k: "lit", v: '"abc', tokKind: "str", line: 1 },
            elseBody: null,
            line: 1,
          },
          {
            k: "expr",
            expr: {
              k: "macro",
              name: "println",
              delims: ["(", ")"],
              tokens: [
                { t: "str", v: '"{}"', line: 1, col: 1 },
                { t: "punct", v: ",", line: 1, col: 5 },
                { t: "id", v: "bad", line: 1, col: 7 },
              ],
              line: 1,
            },
            semi: true,
            line: 1,
          },
        ],
        line: 1,
      },
    ],
  };
  const code = emit(ast).code;
  assert.match(code, /let bad: String = "abc;/);
  assert.match(code, /println!\("\{\}", bad\);/);
});

# TypeScript subset v1 (E08-S01)

The documented TypeScript subset that `skott translate` (E08-S02) accepts.
A program inside this subset translates to the Rust dialect; anything
outside it is reported in `unsupported[]` with file, line, column and
reason, and no output file is written. The subset is deliberately the
intersection of what plain TypeScript programs use for computation and
what the Rust dialect expresses directly: typed functions, loops,
conditionals, arrays and strings. No classes, no callbacks, no async.

The 15-program corpus in `corpus/ts-subset/` was authored **before**
the translator implementation: at authoring time `packages/translate/src`
held only the E01 scaffold stub (`3d7f8eb`, which the corpus commit
`30b276d` does not touch), and the corpus commit precedes the first
translator implementation file (E08-S02). Each corpus program is self-contained, reads
no stdin, takes no arguments, and prints only through `console.log`.

## The number rule

- TypeScript `number` maps to `f64`. TypeScript has no integer type:
  every numeric literal, parameter and variable below is a `number`,
  and integer-valued results are still `f64` values that happen to be
  whole.
- Because `f64` printing can differ between Node and Rust, corpus
  programs avoid values whose printed form differs between Node and
  Rust: no exponent form (no very large or very small magnitudes, so
  no `1e+21` style output), no `-0`, and no `Infinity`/`NaN`.
- Programs print either integer-valued numbers plainly or fixed
  precision via `toFixed(n)` (for example `balance.toFixed(2)`), where
  both runtimes round to the same decimal digits for the magnitudes
  used. Division results that are not exact are only ever printed
  through `toFixed`.

## Supported constructs

One example each. Constructs not listed here are unsupported.

| #   | Construct                                                                                                                              | Example                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | `let` / `const` declarations with type annotations (`number`, `string`, `boolean`, `number[]`, `string[]`, `boolean[]`, nested arrays) | `const limit: number = 50;`                                    |
| 2   | Function declarations with typed parameters and a typed return, calls, and `return`                                                    | `function add(a: number, b: number): number { return a + b; }` |
| 3   | `if` / `else if` / `else`                                                                                                              | `if (n % 3 === 0) { label = "Fizz"; } else { label = ""; }`    |
| 4   | C-style `for` loops                                                                                                                    | `for (let i: number = 0; i < n; i++) { total += i; }`          |
| 5   | `while` loops                                                                                                                          | `while (low <= high) { low = mid + 1; }`                       |
| 6   | `break` and `continue`                                                                                                                 | `if (done) { break; }`                                         |
| 7   | Arithmetic `+ - * / %` and unary `-`                                                                                                   | `return (fahrenheit - 32) * 5 / 9;`                            |
| 8   | Strict equality `===` / `!==` and comparisons `< <= > >=`                                                                              | `if (values[i] === target) { found = true; }`                  |
| 9   | Logical `&&`, `                                                                                                                        |                                                                | `, `!` | `if (a > 0 && !ready) { count++; }` |
| 10  | Assignment and compound assignment `= += -= *= /= %=`                                                                                  | `balance += balance * rate;`                                   |
| 11  | Increment/decrement `i++`, `i--` as statements and loop updates                                                                        | `count++;`                                                     |
| 12  | Array literals, indexing, index assignment, `.length`, `.push`                                                                         | `table.push(i);` and `table[guess] = 0;`                       |
| 13  | String literals, concatenation with `+` (a `number` operand converts to its plain decimal form), `.length`, `.charAt(i)`, `===`        | `line = line + " " + primes[i];`                               |
| 14  | `number.toFixed(n)` for fixed-precision printing                                                                                       | `console.log(balance.toFixed(2));`                             |
| 15  | `console.log` of one or more `string`/`number`/`boolean` values (space-separated)                                                      | `console.log("hits:", count);`                                 |
| 16  | Boolean literals `true` / `false`, numeric and string literals                                                                         | `let swapped: boolean = true;`                                 |
| 17  | Block scoping with braces, and `//` / `/* */` comments                                                                                 | `/* pinned output */`                                          |

Function signatures must be fully annotated (every parameter and the
return type). Variables should carry an annotation; the corpus
annotates every declaration.

## Unsupported constructs

One example each. A program using any of these is a negative case: the
translator lists the construct in `unsupported[]` and writes no `.rs`.

| #   | Construct                                                          | Example                                 | Why                                       |
| --- | ------------------------------------------------------------------ | --------------------------------------- | ----------------------------------------- |
| 1   | Classes, `new`, `this`                                             | `const r = new Rectangle(4, 3);`        | No object model in the subset (corpus 13) |
| 2   | Arrow functions, callbacks, closures                               | `const f = (x: number) => x * 2;`       | No function values (corpus 15)            |
| 3   | Array callback methods `map` / `filter` / `reduce` / `forEach`     | `values.map(doubled)`                   | Require callbacks (corpus 15)             |
| 4   | `async` / `await` and `Promise`                                    | `const v = await doubled(x);`           | Synchronous subset only (corpus 14)       |
| 5   | Object literals and object types, `interface`, `type` aliases      | `const p = { x: 1 };`                   | No records in the subset                  |
| 6   | Destructuring assignment/declaration                               | `const [a, b] = pair;`                  | Arrays are only indexed                   |
| 7   | Spread and rest `...`                                              | `const all = [...values, 4];`           | No variadic or spread forms               |
| 8   | `import` / `export` modules                                        | `import { f } from "./lib";`            | Programs are single-file                  |
| 9   | Generics                                                           | `function id<T>(x: T): T { return x; }` | Only the listed concrete types            |
| 10  | `enum`                                                             | `enum Colour { Red, Green }`            | `string`/`number` literals only           |
| 11  | Optional chaining `?.` and nullish `??`                            | `row?.length`                           | No nullable values in the subset          |
| 12  | Union and nullable types                                           | `let x: number \| null = null;`         | One concrete type per name                |
| 13  | Template literals                                                  | `` `value ${x}` ``                      | Use `+` concatenation                     |
| 14  | Ternary conditional `?:`                                           | `const s = ok ? "y" : "n";`             | Use `if`/`else`                           |
| 15  | `switch`                                                           | `switch (n) { case 1: break; }`         | Use `if`/`else if` chains                 |
| 16  | `do...while`, `for...of`, `for...in`                               | `for (const v of values) { ... }`       | C-style `for` and `while` only            |
| 17  | `try` / `catch` / `throw`                                          | `try { f(); } catch { g(); }`           | No exception surface                      |
| 18  | `Math.*` and other library calls                                   | `Math.floor(x)`                         | Arithmetic operators only                 |
| 19  | String methods beyond `charAt`/`length`                            | `word.split(" ")`                       | No `split`/`join`/`replace` in v1         |
| 20  | Bitwise operators `& \| ^ ~ << >>`                                 | `flags & 4`                             | Arithmetic and logical operators only     |
| 21  | DOM and Node APIs, any `process.*`, `require`, file or network I/O | `process.argv`                          | `console.log` is the only output surface  |
| 22  | Loose equality `==` / `!=`                                         | `if (x == null) { ... }`                | Strict `===` / `!==` only                 |

## The corpus

`corpus/ts-subset/<n>/` holds 15 programs of 30–150 lines, each with
`main.ts` and an `expected-output.txt` produced by running the program
with the pinned Node (`.nvmrc`, 22.23.4:
`node --experimental-strip-types main.ts`). `scripts/check-ts-subset-corpus.ts`
re-runs every program and diffs the output; the same check runs as
`packages/translate/test/ts-subset-corpus.test.ts`.

"In subset" = _no_, marked **negative**, means the program
deliberately uses an unsupported construct (rows 13–15). Programs
marked _adapted_ carry a provenance line (source URL and licence) in
the table below and in the header comment of their `main.ts`.

| Program                     | In subset     | Provenance / note                                                                                                                          |
| --------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 01-fizzbuzz                 | yes           | own program                                                                                                                                |
| 02-fibonacci                | yes           | adapted — https://github.com/TheAlgorithms/TypeScript/blob/master/maths/fibonacci.ts (MIT licence)                                         |
| 03-binary-search            | yes           | adapted — https://github.com/TheAlgorithms/TypeScript/blob/master/search/binary_search.ts (MIT licence)                                    |
| 04-grade-report             | yes           | own program                                                                                                                                |
| 05-vowel-count              | yes           | own program                                                                                                                                |
| 06-savings-plan             | yes           | own program                                                                                                                                |
| 07-prime-sieve              | yes           | adapted — https://github.com/TheAlgorithms/TypeScript/blob/master/maths/sieve_of_eratosthenes.ts (MIT licence)                             |
| 08-matrix-add               | yes           | own program                                                                                                                                |
| 09-temperature-table        | yes           | own program                                                                                                                                |
| 10-reverse-string           | yes           | adapted — https://exercism.org/tracks/typescript/exercises/reverse-string (MIT licence), track repo https://github.com/exercism/typescript |
| 11-bubble-sort              | yes           | adapted — https://github.com/TheAlgorithms/TypeScript/blob/master/sorts/bubble_sort.ts (MIT licence)                                       |
| 12-word-tally               | yes           | own program                                                                                                                                |
| 13-negative-class           | no (negative) | own program — negative case: class, `new`, `this` (unsupported row 1)                                                                      |
| 14-negative-async           | no (negative) | own program — negative case: `async`/`await`, `Promise` (unsupported row 4)                                                                |
| 15-negative-arrow-callbacks | no (negative) | own program — negative case: arrow functions and array callbacks (unsupported rows 2–3)                                                    |

## Changelog

- v1 (E08-S01): initial subset, number rule, and the 15-program corpus
  authored before the translator (E08-S02).

<!-- BEGIN TASK -->
Write a CLI program named `tempband` that reads temperature readings from standard input, one decimal integer per line, and prints exactly one line: `freezing=N cold=N cool=N warm=N hot=N invalid=N`. A valid reading is a non-empty run of decimal digits (one trailing carriage return ignored, leading zeros accepted) whose value fits in u32; bands are freezing below 10, cold 10 to 19, cool 20 to 26, warm 27 to 32, and hot 33 or above. Empty lines, lines containing any non-digit byte, and values above 4294967295 are invalid and only increase the invalid count. The final line counts even without a trailing newline, and a trailing newline at end of input does not add an empty line. Exit 0 on success and 2 when stdin cannot be read.
<!-- END TASK -->
<!-- BEGIN GUIDE -->
# Rattle (.rt) syntax guide

Excerpted from the Rattle guide (`rattle/docs/GUIDE.md`) and reference
(`rattle/docs/REFERENCE.md`) of the pinned compiler tree
(`skott.toml [compiler]` rev), at the same topical scope as the
Skott guide: crate layout, functions and contracts, types and
values, operators and overflow, loops and invariants, proofs, and
I/O in `main`. Text below is quoted from those documents; see them
for the full rules.

## Setting up a crate

A crate keeps its code, specifications and proofs in separate folders. To learn what a crate promises, you only need to read its contracts, its `specs/`, the definitions that they import, and its Bazel file, since AnTT checks the proofs for you.

| Path | Contents |
|---|---|
| `src/` | The code and its contracts, in `.rt` files. Code without contracts can also use `.rs` files. |
| `specs/` | The definitions that contracts use, written in AnTT |
| `proofs/` | The proofs, also written in AnTT |
| `lemmas/` | Proofs that other crates can import |
| `BUILD.bazel` | A `rattle_library` or `rattle_binary` rule |

The crate's name is defined in its Bazel file, and its root is `src/main.rt` or `src/lib.rt`.

Building a crate also verifies it, including its `#[test]` functions, and the build fails unless every proof checks, apart from any modules that its Bazel file lists as unproved. A passing build prints nothing about its proofs except for any axioms, and `o3 = True` in a binary's rule gives you an optimized executable.

## Contracts

A contract states what a function assumes and what it guarantees.

```rattle
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}
```

The text within a clause's braces is an AnTT proposition, and it never runs. AnTT applies functions without parentheses, so `specs.larger x y` is like `specs::larger(x, y)`, and this clause reads "the return value equals the larger of `x` and `y`". The compiler puts the following names in scope for each clause:

- **Arguments**: Each of the function's parameters is available under its own name.
- **The return value**: An `ensures` clause calls it `result`.
- **Your specifications**: `specs` is the crate's own AnTT library, from its `specs/` folder. Clauses can't call Rattle functions, so this is where you define the vocabulary for your contracts.
- **Your types and constants**: `types` has the AnTT definitions that the compiler generates for them, such as `types.LIMIT`.
- **A prelude**: Common definitions for numbers, lists and logic are always available, and `ghost { from .. use .. };` imports more.

Clauses work with mathematical values, so a `u8` is a natural number and a `Vec` is a list. We write `≡` for equality, `×` for "and", `⊎` for "or" and `→` for "implies". Signed integers have type `ℤ` and their own operators, as in `x <ℤ pos 100`.

A function's contract is made up of the following clauses and attributes.

| Syntax | Meaning |
|---|---|
| No contract | The function has no undefined behavior and does no IO except through its arguments or a static, but it may panic or never return. |
| `requires { P }` | Each verified caller must prove `P`. Nothing checks it at run time. |
| `ensures { Q }` | `Q` holds if the function returns. |
| `#[never_panics]` | The function doesn't panic. |
| `#[total]` | The function doesn't panic, and it terminates if no thread is starved. A system call may block, so total code does no IO. |
| `#[unconfined]` | The function may exit and do any IO, such as `println!`. |

A `main` that uses `println!` has to be unconfined, so it can't be total or have an `ensures`.

References need a way to talk about change. For a `&`, `x.now` is the value that it points to. For a `&mut`, `x.old` is the value before the call and `x.new` is the value when the borrow ends.

### Invariants and models

Types can have contracts too. An invariant is a fact that verified code keeps true for every value of a type, and a model is the mathematical value that stands for it in contracts.

## Proofs

For most safe code, the compiler handles the reasoning about memory and leaves you a list of goals, which are the facts that it needs you to prove. The build prints each open goal along with what is known at that point in the code.

You can write `?` for any part of a proof that you haven't finished, and the build will print what it needs there. You can also set a default tactic in `proofs/Lib.antt`, which tries every goal that you haven't proven yourself.

```antt
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
```

If several goals need the same fact, state it once in the function's body with `prove!`.

To prove something about a loop, you give it an invariant, which is a fact that holds on every iteration. To prove that a loop or recursive function terminates, you give it a measure, which is a number that always decreases. Both go in `proofs/Invariants.antt`, and the reference has a full example.

## Operators need proofs

Rattle doesn't check for overflows or out of bounds indices at run time. Instead, each of these operators creates a proof obligation.

| You write | You prove |
|---|---|
| `a + b`, `a - b`, `a * b`, `-a` | It doesn't overflow. |
| `a / b`, `a % b` | `b` isn't zero and the quotient doesn't overflow. |
| `a << n`, `a >> n` | `n` isn't negative and is less than the number of bits in `a`. |
| `a[i]` | `i` is in bounds. |
| `&a[i..j]` | The range is in bounds and, for strings, falls on character boundaries. |
| `n as u8` | The number fits. A `usize` may have 32 bits, unless the crate has `#![targets("x86_64-linux")]`. |
| Arithmetic on `f32` or `f64` | The result isn't NaN. |

Use methods like `wrapping_add` if you want wrapping, and `std::num::MaybeNan<f64>` if you want to allow NaNs.

## Types are linear unless they implement `Drop`

Rattle has three kinds of types, which differ in what happens when a value goes out of scope.

- **Linear (the default)**: A value must be consumed exactly once, so letting it go out of scope is an error.
- `Drop`: These types are affine, like most Rust types, so a value may go out of scope. The compiler then drops it, which can optionally run your own destructor.
- `Copy`: A value may go out of scope too, and it can be duplicated freely with a `memcpy`. These types have no destructor.

Type parameters are also linear by default, so generic code that drops a `T` needs a `T: Drop` bound. For your own types, deriving `Drop` gives you Rust's usual behavior.

## Panics abort

There is no unwinding, so a panic kills the process with `SIGILL` without running any destructors. Most of the library's panics print a message to standard error, but `panic!` and `assert!` generally only do so in crates that use the Rust dialect. A stack overflow silently kills the process with `SIGTRAP`.

## Every type has a size

`str`, `[T]` and `dyn Trait` aren't types in Rattle. Instead, pointers like `&[T]` and `Box<dyn Trait>` are two-word library structs, and a generic item only accepts these arguments if it explicitly supports them.

## I/O scope note

Std APIs for arguments, standard input and files are available in
the pinned tree (`std::env::args()` / `Args::next_bytes`,
`std::io::stdin().lock().read_line`, `std::fs::read_to_string`);
programs using them build in proved mode from an `#[unconfined]`
`main` (see `docs/gates/M4-io-probe.md`). The proved part of such a
program is its total core logic; `main` is the unconfined glue.

## What is missing

- **Library contracts**: All but a few modules of the library are proven safe, but most of it doesn't have functional contracts yet. For example, you can't prove anything that depends on what some iterators yield.
- **Complete proof generation**: The compiler can't generate proofs for some safe code, and for some valid functions it generates a proof that doesn't check. Very large functions and crates can also exceed AnTT's step limit.
<!-- END GUIDE -->
<!-- BEGIN CONTRACT -->
//! Frozen contract attachment for tempband (rt arm). Read-only:
//! do not edit. Signatures only; bodies are the agent's task.
//! Clause ids C1-C7 are shared across the skott, rt and verus
//! contract files of this task.

//! C1: the band index never exceeds 4.
//! C2: a value is below 10 exactly when its band is 0.
//! C3: a value is below 20 exactly when its band is at most 1.
//! C4: a value is below 27 exactly when its band is at most 2.
//! C5: a value is below 33 exactly when its band is at most 3.
//! C6: a value is at least 33 exactly when its band is 4.
//! C7: the line parse is the exact decimal fold: the value is the
//!     running decimal accumulator pinned at 4294967295 from the
//!     first digit that would cross the u32 ceiling, and ok is
//!     false from that digit on (and on any non-digit).

#[total]
pub fn band_of(v: u32) -> u32
    ensures c1 { result ≤ 4 }
    ensures c2 { (¬(v < 10) ⊎ (result ≡ 0)) × (¬(result ≡ 0) ⊎ (v < 10)) }
    ensures c3 { (¬(v < 20) ⊎ (result ≤ 1)) × (¬(result ≤ 1) ⊎ (v < 20)) }
    ensures c4 { (¬(v < 27) ⊎ (result ≤ 2)) × (¬(result ≤ 2) ⊎ (v < 27)) }
    ensures c5 { (¬(v < 33) ⊎ (result ≤ 3)) × (¬(result ≤ 3) ⊎ (v < 33)) }
    ensures c6 { (¬(33 ≤ v) ⊎ (result ≡ 4)) × (¬(result ≡ 4) ⊎ (33 ≤ v)) };

#[total]
pub fn read_temp(line: &[u8]) -> (u32, bool)
    ensures { result.0 ≡ (specs.reading line.now).0 }
    ensures { result.1 ≡ (specs.reading line.now).1 };
<!-- END CONTRACT -->

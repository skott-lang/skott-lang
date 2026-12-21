<!-- BEGIN TASK -->
Write a CLI program named `tempband` that reads temperature readings from standard input, one decimal integer per line, and prints exactly one line: `freezing=N cold=N cool=N warm=N hot=N invalid=N`. A valid reading is a non-empty run of decimal digits (one trailing carriage return ignored, leading zeros accepted) whose value fits in u32; bands are freezing below 10, cold 10 to 19, cool 20 to 26, warm 27 to 32, and hot 33 or above. Empty lines, lines containing any non-digit byte, and values above 4294967295 are invalid and only increase the invalid count. The final line counts even without a trailing newline, and a trailing newline at end of input does not add an empty line. Exit 0 on success and 2 when stdin cannot be read.
<!-- END TASK -->
<!-- BEGIN GUIDE -->
# Verus syntax guide

Excerpted from the pinned Verus guide (`source/docs/guide/src/` of
verus-lang/verus at `release/0.2026.12.20.7c69201`, the pinned
release in `bench/manifest.json`), at the same topical scope as the
Skott guide: building, functions and contracts, integers and
arithmetic, overflow, loops and recursion, and spec signatures.
Text below is quoted from those chapters; see them for the full
rules. (This file is assembled from the pinned sources by excerpt;
the sources are fetched at the pinned ref, not vendored. The
mdBook include-directive example references in the source chapters are
expanded inline below from the pinned `examples/guide/*.rs` files
(anchor ranges included verbatim), so this frozen guide is
self-contained; one upstream anchor has no `ANCHOR_END` marker at
the pinned ref and is taken up to the next anchor marker.)


## Building and running Verus (getting_started_cmd_line.md)

# Getting started on the command line

## 1. Install Verus.

To install Verus, follow the instructions at [INSTALL.md](https://github.com/verus-lang/verus/blob/main/INSTALL.md).

## 2. Verify a sample program.

Create a file called `getting_started.rs`, and paste in the following contents:

```rust
use vstd::prelude::*;

verus! {

spec fn min(x: int, y: int) -> int {
    if x <= y {
        x
    } else {
        y
    }
}

fn main() {
    assert(min(10, 20) == 10);
    assert(min(-10, -20) == -20);
    assert(forall|i: int, j: int| min(i, j) <= i && min(i, j) <= j);
    assert(forall|i: int, j: int| min(i, j) == i || min(i, j) == j);
    assert(forall|i: int, j: int| min(i, j) == min(j, i));
}

} // verus!
```

To run Verus on the file:

If on macOS, Linux, or similar system, run:

```
/path/to/verus getting_started.rs
```

If on Windows, run:

```
.\path\to\verus.exe getting_started.rs
```

You should see the following output:

```
note: verifying root module

verification results:: 1 verified, 0 errors
```

This indicates that Verus successfully verified 1 function (the `main` function).

### Try it on code that won't verify

If you want, you can try editing the `getting_started.rs` file
to see a verification failure.
For example, if you add the following line to `main`:

```
    assert(forall|i: int, j: int| min(i, j) == min(i, i));
```

you will see an error message:

```
note: verifying root module

error: assertion failed
  --> getting_started.rs:19:12
   |
19 |     assert(forall|i: int, j: int| min(i, j) == min(i, i));
   |            ^^^^^^ assertion failed

error: aborting due to previous error

verification results:: 0 verified, 1 errors
```

## 3. Compile the program

The command above only verifies the code, but does not compile it. If you also want to compile
it to a binary, you can run `verus` with the `--compile` flag.

If on macOS, Linux, or similar system, run:

```
/path/to/verus getting_started.rs --compile
```

If on Windows, run:

```
.\path\to\verus.exe getting_started.rs --compile
```

Either will create a binary `getting_started`.

However, in this example, the binary won't do anything interesting
because the `main` function contains no executable code ---
it contains only statically-checked assertions,
which are erased before compilation.

## 4. Learn more about Verus

[Continue with the tutorial](./verus_macro_intro.md), starting with an explanation of the `verus!` macro from the above example.

## Integers and arithmetic (integers.md)

# Integer types

Rust supports various
[fixed-bit-width integer types](https://doc.rust-lang.org/book/ch03-02-data-types.html#integer-types):

- `i8`, `i16`, `i32`, `i64`, `i128`, `isize`
- `u8`, `u16`, `u32`, `u64`, `u128`, `usize`

To these, Verus adds two more integer types to represent arbitrarily large integers in specifications:

- int
- nat

The type `int` is the most fundamental type for reasoning about integer arithmetic in Verus.
It represents [all mathematical integers](https://en.wikipedia.org/wiki/Integer),
both positive and negative.
The SMT solver contains direct support for reasoning about values of type `int`.

Internally, Verus uses `int` to represent the other integer types,
adding mathematical constraints to limit the range of the integers.
For example, a value of the type `nat` of [natural numbers](https://en.wikipedia.org/wiki/Natural_number) 
is a mathematical integer constrained to be greater than or equal to `0`.
Rust's fixed-bit-width integer types have both a lower and upper bound;
a `u8` value is an integer constrained to be greater than or equal to `0` and less than 256:

```rust
fn test_u8(u: u8) {
    assert(0 <= u < 256);
}
```

The bounds of `usize` and `isize` are platform dependent.
By default, Verus assumes that these types may be either 32 bits or 64 bits wide,
but [this assumption may be configured](./reference-global.md#with-usize-and-isize).
Verus recognizes the constants
[`usize::BITS`](https://doc.rust-lang.org/std/primitive.usize.html#associatedconstant.BITS),
[`usize::MAX`](https://doc.rust-lang.org/std/primitive.usize.html#associatedconstant.MAX),
[`isize::MAX`](https://doc.rust-lang.org/std/primitive.isize.html#associatedconstant.MAX),
and
[`isize::MIN`](https://doc.rust-lang.org/std/primitive.isize.html#associatedconstant.MIN),
which are useful for reasoning symbolically
about the `usize` integer range.

## Using integer types in specifications

Since there are 14 different integer types (counting `int`, `nat`, `u8`...`usize`, and `i8`...`isize`),
it's not always obvious which type to use when writing a specification.
Our advice is to be as general as possible by default:
- Use `int` by default, since this is the most general type and is supported most efficiently by the SMT solver.
  - Example: the Verus [sequence library](https://github.com/verus-lang/verus/blob/main/source/vstd/seq.rs)
    uses `int` for most operations, such as indexing into a sequence.
  - Note: as discussed below, most arithmetic operations in specifications produce values of type `int`,
    so it is usually most convenient to write specifications in terms of `int`.
- Use `nat` for return values and datatype fields where the 0 lower bound is likely to provide useful information,
  such as lengths of sequences.
  - Example: the Verus [`Seq::len()` function](https://github.com/verus-lang/verus/blob/main/source/vstd/seq.rs)
    returns a `nat` to represent the length of a sequence.
  - The type `nat` is also handy for proving that recursive definitions terminate;
    you might want to define a recursive `factorial` function to take a parameter of type `nat`,
    if you don't want to provide a definition of `factorial` for negative integers.
- Use fixed-width integer types for fixed-width values such as bytes.
  - Example: the bytes of a network packet can be represented with type `Seq<u8>`, an arbitrary-length sequence of 8-bit values.

Note that `int` and `nat` are usable only in ghost code;
they cannot be compiled to executable code.
For example, the following will not work:

```rust
fn main() {
    let i: int = 5; // FAILS: executable variable `i` cannot have type `int`, which is ghost-only
}
```

## Integer constants

As in ordinary Rust, integer constants in Verus can include their type as a suffix
(e.g. `7u8` or `7u32` or `7int`) to precisely specify the type of the constant:

```rust
fn test_consts() {
    let u: u8 = 1u8;
    assert({
        let i: int = 2int;
        let n: nat = 3nat;
        0int <= u < i < n < 4int
    });
}
```

Usually, but not always, Verus and Rust will be able to infer types for integer constants,
so that you can omit the suffixes unless the Rust type checker complains about not being able to infer the type:

```rust
fn test_consts_infer() {
    let u: u8 = 1;
    assert({
        let i: int = 2;
        let n: nat = 3;
        0 <= u < i < n < 4
    });
}
```

Note that the values `0`, `u`, `i`, `n`, and `4` in the expression `0 <= u < i < n < 4`
are allowed to all have different types ---
you can use `<=`, `<`, `>=`, `>`, `==`, and `!=` to compare values of different integer types inside ghost code

## Proving absence of overflow (overflow.md)

# Proving Absence of Overflow

Whenever Verus executable code performs a mathematical operation on
concrete (non-ghost) variables, Verus makes sure that it doesn't overflow.
This is useful because it prevents unexpected overflow (a common bug) and
because it allows simpler reasoning, e.g., not forcing the SMT solver to
reason about the possibility that `x + y` results in `(x + y) % pow(2,
32)`. However, it creates an obligation on the developer to prove that
every one of their operations can't overflow. We saw in the previous
section about [Devising loop invariants](invariants.md) that this
necessitates additional proof work.

One way to deal with this is to place explicit bounds on variables'
values so that the solver can infer that the code can't overflow. For
instance, the following simple function to compute a sum fails to verify because it
might overflow:
```rust
fn compute_sum_fails(x: u64, y: u64) -> (result: u64)
    ensures
        result == x + y,
{
    x + y  // error: possible arithmetic underflow/overflow
}
```
But this version succeeds at verification because the solver can easily tell
that the bounds prevent overflow:
```rust
fn compute_sum_limited(x: u64, y: u64) -> (result: u64)
    requires
        x < 1000000,
        y < 1000000,
    ensures
        result == x + y,
{
    x + y
}
```

Another way to deal with overflow is to explicitly check for it at
runtime. For this, one can use operations from the Rust standard library
like `checked_add` and `checked_mul`. These operations return an `Option`,
with the value `None` indicating that an overflow would have resulted.
Verus includes specifications for these, enabling their direct use.
This example illustrates how:
```rust
fn compute_sum_runtime_check(x: u64, y: u64) -> (result: Option<u64>)
    ensures
        match result {
            Some(z) => z == x + y,
            None => x + y > u64::MAX,
        },
{
    x.checked_add(y)
}
```

This works well for single operations, but performing multiple chained
operations of addition and/or multiplication is trickier. This is because
whenever overflow occurs one has to stop, and it's not clear that the
entire chain of operations collectively would have overflowed. For this
circumstance, the Verus standard library includes structs named
`CheckedU8`, `CheckedU16`, etc. Each of these can continue operating even
after it overflows, maintaining its true non-overflowing value in ghost
state. To see the value in this, consider the Fibonacci example from the
previous section about [Devising loop invariants](invariants.md). If we use
`CheckedU64`, as in the following example, we don't need to invoke
`lemma_fib_is_monotonic` to prove that the result can't overflow:
```rust
fn fib_checked(n: u64) -> (result: u64)
    requires
        fib(n as nat) <= u64::MAX
    ensures
        result == fib(n as nat),
{
    if n == 0 {
        return 0;
    }
    let mut prev: CheckedU64 = CheckedU64::new(0);
    let mut cur: CheckedU64 = CheckedU64::new(1);
    let mut i: u64 = 1;
    while i < n
        invariant
            0 < i <= n,
            fib(n as nat) <= u64::MAX,
            cur@ == fib(i as nat),
            prev@ == fib((i - 1) as nat),
        decreases n - i,
    {
        i = i + 1;
        let new_cur = cur.add_checked(&prev);
        prev = cur;
        cur = new_cur;
    }
    cur.unwrap()
}
```
There is a small cost in performance and memory footprint, since the
checked versions consist of a runtime `Option<u64>` instead of a `u64`, but
in return the code is simpler. Another advantage is that we can remove the
precondition mandating that the result must fit in a `u64`, and correctly
handle the possibility of overflow:
```rust
fn fib_checked_no_precondition(n: u64) -> (result: Option<u64>)
    ensures
        match result {
            Some(x) => x == fib(n as nat),
            None => fib(n as nat) > u64::MAX,
        },
{
    if n == 0 {
        return Some(0);
    }
    let mut prev: CheckedU64 = CheckedU64::new(0);
    let mut cur: CheckedU64 = CheckedU64::new(1);
    let mut i: u64 = 1;
    while i < n
        invariant
            0 < i <= n,
            cur@ == fib(i as nat),
            prev@ == fib((i - 1) as nat),
        decreases n - i,
    {
        i = i + 1;
        let new_cur = cur.add_checked(&prev);
        prev = cur;
        cur = new_cur;
    }
    cur.to_option()
}
```

## Recursion and loops (recursion_loops.md)

# Recursion and loops

Suppose we want to compute the nth 
[triangular number](https://en.wikipedia.org/wiki/Triangular_number):

```
triangle(n) = 0 + 1 + 2 + ... + (n - 1) + n
```

We can express this as a simple recursive function:

```rust
spec fn triangle(n: nat) -> nat
    decreases n,
{
    if n == 0 {
        0
    } else {
        n + triangle((n - 1) as nat)
    }
}
```

This chapter discusses how to define and use recursive functions,
including writing `decreases` clauses and using fuel.
It then explores a series of verified implementations of `triangle`,
starting with a basic recursive implementation and ending with a while loop.

## Arithmetic in spec code (spec-arithmetic.md)

# Arithmetic in spec code

**Note:** This reference page is about arithmetic in _Verus specification code_.
This page **does not apply** to arithmetic in _executable Rust code_.

For an introduction to Verus arithmetic, see
[Integers and arithmetic](./integers.md).

### Syntax

```verus-grammar
V@[arith_expr] ::= V@[spec_expr] \+ V@[spec_expr]
             | V@[spec_expr] - V@[spec_expr]
             | - V@[spec_expr]
             | V@[spec_expr] \* V@[spec_expr]
             | V@[spec_expr] / V@[spec_expr]
             | V@[spec_expr] % V@[spec_expr]

V@[ineq_expr] ::= | V@[spec_expr] <= V@[spec_expr]
              | V@[spec_expr] <  V@[spec_expr]
              | V@[spec_expr] >= V@[spec_expr]
              | V@[spec_expr] >  V@[spec_expr]
```

### Typing

In spec code, the results of arithmetic are automatically widened to avoid overflow or wrapping.
The types of various operators, given as functions of the input types, are summarized in
the below table.
Note that in most cases, the types of the inputs are not required to be the same.

| operation | LHS type            | RHS type             | result type | notes                |
|-----------|---------------------|----------------------|-------------|----------------------|
| `<=` `<` `>=` `>`  | t<sub>1</sub>  | t<sub>2</sub>    | bool        |                      |
| `+`         | t<sub>1</sub>     | t<sub>2</sub>        | int         | except for nat + nat |
| `+`         | nat               | nat                  | nat         |                      |
| `-`         | t<sub>1</sub>     | t<sub>2</sub>        | int         |                      |
| `*`         | t<sub>1</sub>     | t<sub>2</sub>        | int         | except for nat * nat |
| `*`         | nat               | nat                  | nat         |                      |
| `/`         | t                 | t                    | int         | for i8...isize, int  |
| `/`         | t                 | t                    | t           | for u8...usize, nat  |
| `%`         | t                 | t                    | t           |                      |
| `add(_, _)` | t                 | t                    | t           |                      |
| `sub(_, _)` | t                 | t                    | t           |                      |
| `mul(_, _)` | t                 | t                    | t           |                      |

### Semantics

Due to type-widening, the result of any arithmetic operator is the exact result of the arithmetic
without any consideration for overflow or truncation, with the exception of the named
`add`, `sub`, and `mul` operators, which truncate.

**Quotient and remainder.**
In Verus specifications, `/` and `%` are defined by [Euclidean division](https://en.wikipedia.org/wiki/Euclidean_division).

For `b != 0`, the quotient `a / b` and remainder `a % b` are defined as the unique integers
`q` and `r` such that:

 * `b * q + r == a`
 * `0 <= r < |b|`.

Note that:

 * The remainder `a % b` is always nonnegative
 * The quotient is "floor division" when b is positive
 * The quotient is "ceiling division" when b is negative

Also note that `a / b` and `a % b` are unspecified when `b == 0`.
However, because all spec functions
are total, division-by-0 or mod-by-0 are not hard errors.

## Spec fn signature (reference-spec-signature.md)

# Spec fn signature

The general form of a `spec` function signature takes the form:

```verus-grammar
V@[spec_fn_item] ::=
    R@[visibility]? uninterp? V@[openness]? spec fn R@[function_name] R@[generics]?(R@[args...]) -> R@[type]
        R@[where_clause]?
        V@[recommends_clause]?
        V@[spec_decreases_clause]?
    ( ; | { V@[spec_expr] } )

V@[openness] ::= closed
           | open
           | open ( R@[visibility] )
```

## The `recommends` clause

The `recommends` clause is a "soft precondition", which is sometimes checked for the sake
of diagnostics, but is not a hard requirement for the function to be well-defined.

See [this guide page](./spec_vs_proof.md#recommends) for motivation and overview.

## The `decreases` clause

The `decreases` clause is used to ensure that recursive definitions are well-formed.
Note that if the `decreases` clause has a `when`-subclause, it will restrict the function definition
to the domain.

See [the reference page for `decreases`](./reference-decreases.md) for more information,
or see [the guide page on recursive functions](./recursion.md) for motivation and overview.

## The openness clause

Openness defines the visibility of the body, which may be more restricted than the visibility
of the function name. Specifically:

 * `open` means the body is visible everywhere, to all crates.
 * <code>open(R@[visibility])</code> means the body is visible to the given visibility specifier.
   * e.g., `open(crate)`, `open(self)`, `open(super)`, `open(in some::module::path)`
 * `closed` means the body is visible only within the module where the function is defined; i.e., it is equivalent to `open(self)`.

The openness specifier is required whenever the body is given.

## The `uninterp` specifier

The `uninterp` specifier declares the function as _uninterpreted_, meaning the body of the 
spec function is not specified.

> [!NOTE]
> Uninterpreted functions are usually not useful unless they are used
> in combination with axioms that define the properties of the function. A common use case
> for an uninterpreted function is to define the spec interpretation of a type from a
> trusted (i.e., unverified) library.
>
> However, it _is_ always sound to declare an `uninterp` function with no additional axioms.
<!-- END GUIDE -->
<!-- BEGIN CONTRACT -->
// Frozen contract attachment for tempband (verus arm). Read-only:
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

pub fn band_of(v: u32) -> (verus_out: u32)
    ensures
        // C1
        verus_out <= 4,
        // C2
        (v < 10) == (verus_out == 0),
        // C3
        (v < 20) == (verus_out <= 1),
        // C4
        (v < 27) == (verus_out <= 2),
        // C5
        (v < 33) == (verus_out <= 3),
        // C6
        (v >= 33) == (verus_out == 4);

pub fn read_temp(line: &[u8]) -> (verus_out: (u32, bool))
    ensures
        // C7
        (verus_out.0 as nat, verus_out.1) == reading(line@);
<!-- END CONTRACT -->

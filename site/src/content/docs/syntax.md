---
title: Syntax reference
description: Every construct Skott lowers, passes through or rejects, generated from the grammar coverage table.
group: Language
order: 2
---

## Constructs

| Construct | Skott form | Status | Notes |
| --- | --- | --- | --- |
| record | `record Account { Id: u32 }` | lowered | Lowered to a Rattle record. |
| switch expression | `switch x { A => 1 }` | lowered | Lowered to a Rattle match. |
| in / ref borrows | `fn F(in a: T, ref b: T)` | lowered | Borrows carry into the lowered form. |
| mut fn | `mut fn Deposit(id: u32): Result<(), BankError>` | lowered | Mutable function, lowered with its contracts. |
| requires / ensures | `requires amount > 0;` | lowered | Contracts are checked by Rattle. |
| trait declarations | `trait Shape { }` | lowered | Lowered; super-trait bounds pass through raw. |
| rt { ... } escape hatch | `rt { ... }` | passthrough | Raw Rattle block; the body is emitted verbatim, not transpiled. |

## Contracts

A `requires` clause must hold on entry and an `ensures` clause on exit; `old` names the entry value inside `ensures`:

```skott title="Contracts on a deposit"
record Account { Id: u32, Cents: u64 }

mut fn Deposit(id: u32, amount: u64): Result<(), BankError>
  requires amount > 0;
  ensures Cents: this.Total() == old(this.Total()) + amount;
```

## Out-of-subset diagnostic

A construct outside the subset stops the build and points at your `.skott` line.

```text title="Diagnostic (proposed)"
error: construct `struct` is outside the Skott subset
  --> hello/main.skott:12:1
   |
12 | struct Shape { }
   = help: write `record` instead
```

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
| rt { ... } escape hatch | `rt { ... }` | passthrough | Passed through to .rt unchanged. |
| trait declarations | `trait Shape { }` | rejected | Outside the subset; the build stops with a diagnostic. |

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
error: construct `trait` is outside the Skott subset
  --> hello/main.skott:12:1
   |
12 | trait Shape { }
   = help: remove the construct, or rewrite it inside the subset
```

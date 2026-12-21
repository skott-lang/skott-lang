---
title: Getting started
description: Install the CLI, create a project and watch your first contract get proved.
group: Getting started
order: 1
---

## Requirements

**x86-64 Linux + AVX2.** The first compiler build takes 4–6 h and 32 GiB of RAM; macOS runs via remote mode over ssh.

## Install

```bash title="Install the CLI"
npm i -g @skott-lang/cli
```

## First project

```bash title="Create and check a project"
skott init hello && skott check
```

## Check it

Output:

```bash title="Check output"
checking hello/main.skott … 2 contracts: 2 proved  (checked by Rattle on the generated .rt)
```

## Hover a proof

Hover, focus or tap the check tick on an `ensures` line to see why it holds. A contract such as `requires amount > 0` must hold for every call, and `ensures` states what the call guarantees afterwards:

```skott bake=twice-doc title="Twice with proved contracts"
pub total fn Twice(x: in u32): u32
  requires now(x) < 128;
  ensures result == now(x) + now(x);
{
    *x * 2
}

total fn main(): u8
  ensures result == 6;
{
    Twice(&3) as u8
}
```

When the checker proves the contract it reports: `ensures result == now(x) + now(x)` holds for every call (checked by Rattle on the generated .rt).

**Measure yours:** Illustrative numbers never replace your own workload. Run `skott check` on your project and keep the output.

## Next steps

Read the [syntax reference](../syntax/), then rerun the [benchmark](../../benchmark/) yourself.

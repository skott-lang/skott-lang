# Diagnostic classes (Rattle text → `RATTLE-<class>` codes)

Taxonomy-first record for E01-S06 (SPK4). This file is committed before any
`corpus/failing/**/expected.json` (AC1/AC7 verify this order with
`git log --diff-filter=A`). Labels in the corpus come from the injected-defect
description and the compiler text, never from parser output. Coordinates are
`.rt` coordinates only.

Compiler pin: r38, rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(`skott.toml [compiler]`). All examples below were captured verbatim from
pilot failing builds on r38 (as `skott`, Bazel `--output_user_root` under
`/data/skott-run/skott-gate`, warm cache), before the corpus was generated.

Classes (the five codes a parser may emit for Rattle text):

| code | class | phase | meaning |
|---|---|---|---|
| `RATTLE-PARSE` | parse | `parse` | The compiler's front end rejects the token stream: expected-token, unclosed-brace and similar syntax errors. |
| `RATTLE-TYPE-BORROW` | type/borrow | `type` | Type mismatch, unknown name, trait/implementation mismatch, borrow/move errors reported by the bodies step. Includes (captured on r38, E03-S09): `has no method \`x\` in scope`, `has no visible field \`x\``, `this call takes N arguments, but has M`, `does not implement …`. |
| `RATTLE-PROOF-OBLIGATION` | proof-obligation | `proof` | The theorem step reports goals it cannot answer — either `has goals that proofs/ doesn't answer` (unproved target) or `has goals that its tactic doesn't prove` (proved target, captured on r38 in E03-S09). `goal.text` is populated from the first `goal …` line when present. |
| `RATTLE-BUILD-LINK` | build/link | `build` | Build/link-step failures: duplicate definitions at the bodies step, `main`-shape `Termination` errors, and link-step errors (e.g. a missing or mis-shaped `main`). Link-step errors carry no source span in the compiler text; the parser anchors them at `src/main.rt:1:1` by convention (documented here so the convention is part of the taxonomy, not invented by the parser). |
| `RATTLE-UNCLASSIFIED` | unclassified | `build` | Fallback for any compiler text matching no known class. `raw` keeps the verbatim text; nothing is dropped. |

## Verbatim examples (captured on r38, rev above)

### `RATTLE-PARSE`

```text
error: expected a pattern
  --> tests/skott_s3/rpn/src/main.rt:58:10
   |
58 | fn main( {
   |          ^
found 1 error
```

### `RATTLE-TYPE-BORROW`

```text
error: expected `i64`, found `bool`
  --> tests/skott_s3/rpn/src/main.rt:42:35
   |
42 |             Token::Plus => left + true,
   |                                   ^^^^
found 1 error
```

### `RATTLE-PROOF-OBLIGATION`

```text
error: `impl-Bank-open` has goals that proofs/ doesn't answer
  --> tests/skott_s3/bank/src/main.rt:43:5
    goal returns, line 48 : ⟦result ≤ 1⟧ where result = id.result
```

### `RATTLE-BUILD-LINK`

```text
error: `rpn_unproved::main` must be defined in the crate's root, with no parameters and no `async`
```

### `RATTLE-UNCLASSIFIED`

Any text matching none of the patterns above, e.g. a Bazel driver line that
is not compiler diagnostic text:

```text
ERROR: Build did NOT complete successfully
```

parses to one `RATTLE-UNCLASSIFIED` diagnostic whose `raw` is the verbatim
input text.

## Column unit

The compiler's native column unit is measured in E01-S06 (see
`docs/gates/M0-spk4.md`): a diagnostic on a line containing `≡` (and an
astral character) reported the codepoint column, so `columnUnit` is
`"codepoint"` for this rev. Parsers convert with `toUtf16Col` (protocol).

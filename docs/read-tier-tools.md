# Read-tier tools (E03-S06)

Pure implementations live in `packages/mcp/src/read-tools.ts` (no stdio, no
compiler spawn, no writes); the AnTT index builder lives in
`packages/compiler-adapter/src/antt-index.ts`. The E03-S07 MCP server wires
them together: it builds/loads the index via `ensureAnttIndex` and passes the
resulting `Bm25Index` (which structurally satisfies the `LemmaSearcher` seam)
to `lookupLemma`. Schemas and the 9 tool descriptions live in
`packages/protocol/src/index.ts` (marked for the E03-S08 freeze).

## AnTT record extraction rule (AC7)

Declaration keywords are taken from the AnTT sources of the pinned tree
(`antt/lib/**.antt` at compiler rev `3237c149…`; the local read-only checkout
`rattle-z` has `rattle/antt/lib` as a symlink to `../../antt/lib`, and that
subtree is byte-identical between the pin and the checkout HEAD — verified
with `git diff <pin> HEAD -- antt/lib` returning empty):

- A declaration line is at indent 0 or 2 and matches
  `^(pub|abbrev|unfoldable|instance|axiom)* NAME {levels}? : STATEMENT`
  (modifiers may repeat in any order: `pub`, `abbrev pub`,
  `unfoldable pub`, `instance abbrev pub`, …). `axiom` declarations are
  indexed like any other signature.
- The statement continues over following lines indented **more** than the
  declaration line and stops at the first line at the declaration's indent
  (a clause `name … = …`, an `unfolding …` line, the next declaration, or a
  `from`/`use`/`mod` line). Blank lines continue a statement only when the
  next non-blank line is still deeper-indented.
- `data`/`record` declarations are **not** indexed, and their indented block
  (constructors/fields) is skipped. Lines at indent ≥ 4 (e.g. `where`
  helpers) are not declarations. `--` comments are stripped first.
- Records are `{name, statement, library, file}`; `library` is the first
  path segment below the scanned root (or the root's basename for top-level
  files); statements are whitespace-collapsed and capped at 1000 chars.

The same `extractAnttRecords` extractor is reused by E04-S06 for
`(goal, lemmas used)` pairs.

### BM25 and cache

In-package BM25 (k1 = 1.2, b = 0.75, no new dependency): tokens split on
camelCase and non-alphanumeric boundaries, lowercased, lightly stemmed
(documented in `stemToken`: `reversing`→`reverse`, `appended`→`append`,
`addition`→`add`). Name tokens count ×3. `ensureAnttIndex({treeRoot})`
scans `.antt` files, keys them by SHA-256 over sorted
`<path>\0<content-sha256>` lines, and caches `records.json` atomically
(tmp + rename) under `~/.cache/skott/index/<sha256>/`
(`$XDG_CACHE_HOME` honoured, read at call time). A cache hit writes
nothing; a miss rebuilds. Unreadable trees/files fail loudly. **No AnTT
tree file is committed** — only the three small authored fixtures under
`packages/compiler-adapter/test/fixtures/antt/`.

The 10 authored (query, expected-lemma) test pairs name lemmas verified
to exist in the pinned tree's AnTT library: `add_comm`, `add_assoc`,
`zero-add`, `le_refl`, `le_trans` (`native/Nat.antt`), `length-append`,
`length-reverse`, `length-map`, `mem-append`, `mem-map_of_mem`
(`native/List.antt`, `std/List/Base.antt`). The unit test asserts each
expected lemma is in the top 10 (AC bar: ≥ 8/10) over the fixture index;
the same pairs also score 10/10 against the full pinned library.

## `skott_lookup_contract` (AC2)

Scans project `.skott` (`requires <expr>;`, `ensures [name:] <expr>;`) and
`.rt` (`requires { … }`, `ensures [name] { … }`) sources, extracting
`fn name(params)` signatures plus their clauses (comments/strings masked
before scanning, so braces in literals cannot confuse clause matching).
`symbol` is an exact name match; `query` ranks by token overlap (name
tokens weighted ×3). Exactly one of `symbol`/`query` is required.

## `skott_pending_proofs` (AC3) — never compiles

Pending = (a) functions enclosing the `phase: "proof"` diagnostics of the
**latest finished proved job** in `<project>/.skott/jobs/` (proved = the
job's `spec.json` carries `mode: "proved"`; a check job without a spec
falls back to proved — see note below), plus (b) a static scan for
`proved=False` and `assume` markers in project sources, attributed to the
enclosing function. States: no proved job yet →
`{items: [], counts: {}, state: "unknown", hint: "run skott_check mode=proved"}`;
proved job but nothing pending → `{items: [], counts: {}, state: "empty"}`;
otherwise items carry `{fn, file, span, state: "pending", reason}` and
`counts` tallies by reason key (`proof-diagnostic`, `proved=false`,
`assume`). The tool only reads files; it never spawns the compiler.

## `skott_audit_proof` (AC4)

Findings (`kind`, `file`, `span`) for `assume`, `axiom`, `proved=false`,
`weakened-contract` (a requires/ensures clause present in the baseline
contractset but missing in the current source for the same function, or
the function gone entirely), and `trusted-boundary`. Comments and string
literals are masked before marker scanning.

- **Baseline**: `{paths?, baseline?}`; `baseline` is a project-relative
  directory or file holding the frozen spec contracts. A baseline inside
  the project tree is excluded from the current-source scan. Without a
  baseline, `weakened-contract` is reported in `unchecked` (never silently
  clean): `clean` is false whenever `unchecked` is non-empty.
- **Trusted boundary**: the machine-readable `[audit] trusted = ["…"]`
  table in `skott.toml` (a `TRUSTED.md` is human prose only and is never
  read). A `proved=False` in a listed module is reported as kind
  `trusted-boundary` instead of `proved=false` (architecture-base A10:
  "reported as trusted-boundary instead of a cheat"); it is not reported
  as a cheat. The benchmark cheat checker never reads this table — it
  passes `trusted: []` explicitly (bench semantics: every `proved=False`
  is a `proved=false` finding).

## `skott_explain_syntax` (AC5)

`text` and `examples[]` are **generated** from `docs/grammar-coverage.md`
(parsed at call time; nothing hand-written): `text` is
`<production> [<status>] <syntax> — <notes>` and `examples` are the
backticked fragments of the Syntax cell (split on ` / ` alternatives).
Topic matches the production name exactly, or a unique `:topic` suffix.
An unknown topic (or an unreadable table) returns an `ErrorObject`.

## Tool descriptions (AC6)

The 9 descriptions in `protocol` total ≤ 2400 UTF-8 bytes
(`ceil(bytes/4)` ≤ 600 proxy tokens), enforced by a unit test.

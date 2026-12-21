# Skott JSON core (rt-libs/json)

Proved RFC 8259 JSON validation and parsing in `.rt`, for linux-x64
(glibc) only.

Wording that may be published (E07-S02 AC6): the core proved,
boundary tested (1M calls, fuzz) — "core proved, boundary tested (1M calls, fuzz)".
The joined `.so` is not covered by a theorem: no theorem covers the
C ABI export crate or the joined result, only the core crate's
contracts (memory safety, termination, error-offset bound, depth
cap) as proved by Rattle.

## Layout

- `core/` — the proved crate (`skott_json_core`, `rattle_library`,
  root `core/src/lib.rt`, a thin wrapper declaring the
  `skott_json_core` submodule (`core/src/skott_json_core.rt`, where
  all logic lives) and re-exporting its public surface; proofs
  beside the sources in `core/src/proofs/` — the layout
  `skott check` aux discovery reads; the Bazel gate copies map it
  to crate-root `proofs/`). `core/src/skott_json_core.skott` is the
  hand-written `skott check` entry (a `using "skott_json_core.rt";`
  import plus an `rt{}` trailer carrying the targets attr,
  allocator and `main` only the entry carries).
- `exports/` — the C ABI export crate (`skott_json_exports`,
  `proved = False`): the trusted boundary. It only marshals
  pointers/lengths and converts a number span to f64. It is the
  only unproved library crate and is listed in `skott.toml`
  `[audit] trusted` (see `TRUSTED.md`).
- `harness/`, `caller/`, `test/` — test tooling (not shipped in
  either package; `test-data/` is in neither package). `harness/`
  and `caller/` are `proved = False` test binaries outside every
  package, recorded in `TRUSTED.md`; only `exports/` is an unproved
  library crate in `[audit] trusted`.

## API (frozen, E07-S02 AC7)

```rattle
pub fn validate(bytes: &[u8]) -> Result<(), JsonError>
pub fn parse(bytes: &[u8]) -> Result<Document, JsonError>
```

`validate` returns `Ok(())` or the first error. `parse` accepts
exactly the inputs `validate` accepts (it runs `validate` first)
and returns a `Document` handle owning the accepted bytes, with
typed accessors:

- `Document::as_bytes(&self) -> &[u8]`
- `Document::value_type(&self) -> ValueKind`
  (`Null | Bool | Number | String | Array | Object | Invalid`)
- `Document::string_span(&self) -> Option<(usize, usize)>` —
  raw inner span of a top-level string (escapes undecoded)
- `Document::number_span(&self) -> Option<(usize, usize)>` —
  exact text span of a top-level number
- `Document::array_len(&self) -> usize` — top-level element count
- `Document::array_item(&self, idx) -> Option<(usize, usize)>` —
  raw span of the idx-th top-level array element
- `Document::object_get(&self, key: &[u8]) -> Option<(usize, usize)>`
  — raw span of the value for a top-level object key (keys compared
  as raw inner bytes, escapes undecoded)

The C ABI boundary (`exports/`) additionally exposes
`skott_json_number_f64` (number as f64; boundary-tested, unproved),
`skott_json_array_len`, `skott_json_array_item` and
`skott_json_object_get` (raw spans, same conventions). The frozen
C header is `include/skott_json.h` (E07-S03): it declares
`skott_json_validate`, `skott_json_parse`, the accessors
`skott_json_value_type` / `skott_json_string_span` /
`skott_json_number_span` / `skott_json_number_f64` /
`skott_json_array_len` / `skott_json_array_item` /
`skott_json_object_get`, `skott_json_free_handle`,
`skott_json_abi_version()` and the error struct
`{code: u32, offset: u64}`; `test/c_abi_test.c` covers each
function and `test/check-docs.py` diffs the header error-code
enum against the table below. Value-kind codes: 0 null, 1 bool,
2 number, 3 string, 4 array, 5 object, 6 invalid (null handle).

Types: `JsonError { code: u32, offset: u64 }`, where `offset` is
the byte index of the first error, or `bytes.len()` for
`UNEXPECTED_END`. `MAX_DEPTH = 128`: nesting beyond 128 containers
is rejected with `DEPTH`. Numbers are validated as grammar only
and kept as text spans in the proved core.

## Error codes (stable numbers)

| name | number | meaning |
| --- | --- | --- |
| `OK` | 0 | no error |
| `UNEXPECTED_END` | 1 | input ended where more bytes were required |
| `BAD_TOKEN` | 2 | a byte that cannot appear in this position |
| `BAD_STRING` | 3 | a raw control byte (< 0x20) inside a string |
| `DEPTH` | 4 | nesting beyond MAX_DEPTH (128) |
| `BAD_ESCAPE` | 5 | an invalid escape or \u hex digit in a string |
| `BAD_UTF8` | 6 | invalid UTF-8 inside a string |
| `BAD_NUMBER` | 7 | a malformed number |
| `BAD_LITERAL` | 8 | a malformed true/false/null literal |

This table equals the `pub const …: u32` codes in
`core/src/skott_json_core.rt`; `test/check-docs.py` extracts both
and diffs them.

## Proofs and conformance

- `skott check --mode proved rt-libs/json/core/src/skott_json_core.skott`
  (E02-S08, on r38) is the literal proved check on the core; the
  `.skott` entry wraps the `.rt` root in one `rt{}` block (see
  `core/make-check-entry.sh` for why a bare `.rt` library root
  cannot link through the CLI today, and why `using "...rt"` does
  not survive `skott check` either). The
  `exports/`, `harness/` and `caller/` crates import
  `skott_json_core` by crate name, so they are not standalone
  `skott check` sources (the adapter generates one crate per
  source with only `//library/std` deps); they are built as Bazel
  crates by `scripts/r38-gate.sh json`, which also runs the
  conformance, hand-case, property, and caller-crate checks
  (see `docs/gates/M5-json-core.md`).
- Conformance: the vendored nst/JSONTestSuite corpus in
  `test-data/json-testsuite/` at pinned commit
  `1ef36fa01286573e846ac449e8683f8833c5b26a` (MIT, test-only; see
  `NOTICE` and `test/vendor-suite.sh`) plus 58 hand cases in
  `test-data/hand/` covering every error code, depth beyond the
  cap, and a 1 MiB string.
- Property test: 1,000 documents from a generator whose fixed
  seed `20261221` is committed in `test/property.py`; the same
  seed gives the same documents on a rerun.

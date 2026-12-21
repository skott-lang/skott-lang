# Trusted boundary (human prose only)

This file is prose for humans. It is NOT read by any tool. The
machine-readable allow-list is the `[audit] trusted` table in the
project `skott.toml` (format owned by E03-S06):

```toml
[audit]
trusted = ["rt-libs/json/exports"]
```

The single entry is the C ABI export crate `rt-libs/json/exports`
(`proved = False`) — the only unproved library crate. It depends
on the proved core crate
`rt-libs/json/core` and does no JSON logic of its own beyond
pointer/length marshalling and one span-to-f64 conversion. The
audit tool run itself is pending E03-S06; deleting the table entry
must make the audit finding a failure once that tool lands.

Test binaries outside every package: `rt-libs/json/harness` and
`rt-libs/json/caller` are also `proved = False`, but they are test
tooling (conformance harness and AC7 caller crate), compiled and
run only by the gate, and shipped in neither package. They are
therefore NOT library crates and NOT entries in `[audit] trusted`;
the E03-S06 audit format should encode this test-binary exclusion
(outside every package) rather than the allow-list covering them.

# Trusted boundary (human prose only)

This file is prose for humans. It is NOT read by any tool. The
machine-readable allow-list is the `[audit] trusted` table in the
project `skott.toml` (format owned by E03-S06):

```toml
[audit]
trusted = ["rt-libs/json/exports"]
```

The single entry is the C ABI export crate `rt-libs/json/exports`
(`proved = False`). It depends on the proved core crate
`rt-libs/json/core` and does no JSON logic of its own beyond
pointer/length marshalling and one span-to-f64 conversion. The
audit tool run itself is pending E03-S06; deleting the table entry
must make the audit finding a failure once that tool lands.

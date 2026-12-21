# @skott-lang/json

JSON parse/validate library for Node on **linux-x64 (glibc) only**.

- Minimum glibc version: **2.35** (taken from the r38 build host,
  `ldd (Ubuntu GLIBC 2.35-0ubuntu3.19) 2.35`).
- **x86-64-v3 CPU** required (AVX2 / BMI2 / FMA present on both the
  r38 build host and the r141 run host).
- **Linux kernel >= 6.18** for the verification claims (the run host
  r141 runs kernel 7.0; the r38 build host's 5.15 kernel is
  build/check only and its dlopen run is informational, non-gating).

Wording that may be published: the core proved, boundary tested
(1M calls, fuzz) — "core proved, boundary tested (1M calls, fuzz)".
The joined `.so` is not covered by a theorem: no theorem covers the
C ABI export crate or the joined result, only the core crate's
contracts (memory safety, termination, error-offset bound, depth
cap) as proved by Rattle.

## Usage

```js
import { validate, parse } from "@skott-lang/json";

const input = new TextEncoder().encode('{"a":1}');
const error = validate(input); // null when valid, else {code, offset}
const doc = parse(input);      // throws JsonParseError on invalid input
const kind = doc.valueKind;    // 0 null, 1 bool, 2 number, 3 string, 4 array, 5 object
doc.dispose();                 // frees the native handle exactly once
```

The wrapper asserts the native ABI version at load
(`SUPPORTED_ABI_VERSION`); a mismatched native library fails the
load with a `JsonAbiVersionError` instead of calling into an
incompatible binary. On a non-Linux (or non-x64) host, loading
throws an error naming "linux-x64 (glibc) only" rather than a
loader crash. The native library path defaults to the bundled
`native/libskott_json.so`; set `SKOTT_JSON_SO` to an explicit path
to override (a set-but-missing path fails closed, never falling
back to another copy). Every parse handle is freed through the
library's own `skott_json_free_handle` when the document is disposed.

Package only at this stage: publishing to npm is a later story
(licence scan first).

# SkottLang.Json

JSON parse/validate library for .NET on **linux-x64 (glibc) only**.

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

```csharp
using SkottLang.Json;

byte[] input = "{\"a\":1}"u8.ToArray();
var error = SkottJson.Validate(input); // null when valid
using JsonDocument doc = SkottJson.Parse(input);
JsonValueKind kind = doc.ValueType;
```

The managed wrapper asserts the native ABI version at load
(`SkottLang.JsonNative.SupportedAbiVersion`); a mismatched native
library fails the load with a `JsonAbiVersionException` instead of
calling into an incompatible binary. Every parse handle is freed
through the library's own `skott_json_free_handle` when the
document is disposed.

Package only at this stage: publishing to nuget.org is a later
story (licence scan first).

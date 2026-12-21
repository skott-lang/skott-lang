# rt-libs — verified JSON library packages (E07)

Packages built from `rt-libs/` (NuGet `SkottLang.Json`, npm
`@skott-lang/json`, stories E07-S03/E07-S04) are labelled:

**linux-x64 (glibc) only**

Platform assumptions (E07-S01 AC7; recorded in
`docs/gates/M5-ffi-inventory.md`):

- Minimum glibc version: **2.35** — taken from the build host r38
  (`ldd (Ubuntu GLIBC 2.35-0ubuntu3.19) 2.35`). The E07-S01 probe
  `.so` itself requires no symbol newer than GLIBC_2.34
  (`objdump -T`), inside that floor.
- **x86-64-v3 CPU** required (AVX2 / BMI2 / FMA present on both the
  r38 build host and the r141 run host).
- **Linux kernel >= 6.18** for the verification claims (the run host
  r141 runs kernel 7.0; the r38 build host's 5.15 kernel is
  build/check only and its dlopen run is informational, non-gating).

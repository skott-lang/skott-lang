# fraction-type-mod

Injected type defect into corpus/programs/dev/fraction_arithmetic.skott line 13: replace "Gcd(b, a % b)" with "Gcd(b, a % true)".

Build: bazel build //tests/skott_e03s09/fraction-type-mod:fraction_type_mod_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

# c05-proof-inc

Injected proof defect into corpus/contracts/c05_specs_inc/main.skott line 3: replace "ensures result == specs.Inc(x);" with "ensures result == specs.Inc(x) + 1;".

Build: bazel build //tests/skott_e03s09/c05-proof-inc:c05_proof_inc on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

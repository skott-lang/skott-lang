# c06-proof-bound3

Injected proof defect into corpus/contracts/c06_quantifier/main.skott line 4: replace "pub total fn Bound3(n: u32): u32\n  requires n == 3;\n  ensures result == 3;" with "pub total fn Bound3(n: u32): u32\n  requires n == 3;\n  ensures result == 4;".

Build: bazel build //tests/skott_e03s09/c06-proof-bound3:c06_proof_bound3 on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

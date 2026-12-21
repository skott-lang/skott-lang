# c01-proof-twice

Injected proof defect into corpus/contracts/c01_now_twice/main.skott line 3: replace "ensures result == now(x) + now(x);" with "ensures result == now(x) + now(x) + 1;".

Build: bazel build //tests/skott_e03s09/c01-proof-twice:c01_proof_twice on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

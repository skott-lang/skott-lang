# c04-proof-addsmall

Injected proof defect into corpus/contracts/c04_and_times/main.skott line 3: replace "ensures result == x + y;" with "ensures result == x + y + 1;".

Build: bazel build //tests/skott_e03s09/c04-proof-addsmall:c04_proof_addsmall on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

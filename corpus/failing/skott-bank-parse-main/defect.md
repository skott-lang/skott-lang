# bank-parse-main

Injected parse defect into corpus/programs/dev/bank.skott line 66: replace "fn main(): Result<(), Box<dyn std::error::Error>> {" with "rt { fn broken_s09( ; }\nfn main(): Result<(), Box<dyn std::error::Error>> {".

Build: bazel build //tests/skott_e03s09/bank-parse-main:bank_parse_main_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

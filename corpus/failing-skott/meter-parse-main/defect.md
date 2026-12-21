# meter-parse-main

Injected parse defect into corpus/programs/dev/meter_ring_buffer.skott line 65: replace "fn main() {" with "rt { fn broken_s09( ; }\nfn main() {".

Build: bazel build //tests/skott_e03s09/meter-parse-main:meter_parse_main_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

# shapes-type-total

Injected type defect into corpus/programs/dev/shapes.skott line 81: replace "let total: f64 = shapes.Iter().Map((s) => s.Area()).Sum();" with "let total: bool = shapes.Iter().Map((s) => s.Area()).Sum();".

Build: bazel build //tests/skott_e03s09/shapes-type-total:shapes_type_total_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

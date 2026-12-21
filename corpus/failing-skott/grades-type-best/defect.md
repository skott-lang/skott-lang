# grades-type-best

Injected type defect into corpus/programs/dev/grades.skott line 55: replace "let best = student.Scores.Iter().Max().Unwrap();" with "let best: bool = student.Scores.Iter().Max().Unwrap();".

Build: bazel build //tests/skott_e03s09/grades-type-best:grades_type_best_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

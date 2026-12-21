# rpn-type-nomethod

Injected type defect into corpus/programs/dev/rpn.skott line 32: replace "stack.Push(n);" with "stack.PushMissing(n);".

Build: bazel build //tests/skott_e03s09/rpn-type-nomethod:rpn_type_nomethod_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

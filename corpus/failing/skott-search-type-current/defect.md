# search-type-current

Injected type defect into corpus/programs/dev/search_tree.skott line 54: replace "let mut current = in this.Root;" with "let mut current: bool = in this.Root;".

Build: bazel build //tests/skott_e03s09/search-type-current:search_type_current_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

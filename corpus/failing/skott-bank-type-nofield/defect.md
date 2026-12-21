# bank-type-nofield

Injected type defect into corpus/programs/dev/bank.skott line 41: replace "this.Accounts.Len()" with "this.NopeAccounts.Len()".

Build: bazel build //tests/skott_e03s09/bank-type-nofield:bank_type_nofield_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

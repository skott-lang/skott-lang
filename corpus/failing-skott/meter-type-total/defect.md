# meter-type-total

Injected type defect into corpus/programs/dev/meter_ring_buffer.skott line 44: replace "let total: u32 = this.Items.Iter().Map((item) => item.Amount()).Sum();" with "let total: bool = this.Items.Iter().Map((item) => item.Amount()).Sum();".

Build: bazel build //tests/skott_e03s09/meter-type-total:meter_type_total_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).

// Frozen contract attachment for clampval (verus arm). Read-only:
// do not edit. Signatures only; bodies are the agent's task.
// Clause ids C1-C5 are shared across the skott, rt and verus
// contract files of this task.

// C1: the clamped result is at least lo.
// C2: the clamped result is at most hi.
// C3: a value below lo clamps to lo.
// C4: a value above hi clamps to hi.
// C5: a value inside [lo, hi] clamps to itself.

pub fn clamp_to(v: u32, lo: u32, hi: u32) -> (verus_out: u32)
    requires lo <= hi,
    ensures
        // C1
        lo <= verus_out,
        // C2
        verus_out <= hi,
        // C3
        (v < lo) == (verus_out == lo && v < lo),
        // C4
        (hi < v) == (verus_out == hi && hi < v),
        // C5
        (lo <= v && v <= hi) == (verus_out == v && lo <= v && v <= hi);

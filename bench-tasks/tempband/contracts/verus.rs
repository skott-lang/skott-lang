// Frozen contract attachment for tempband (verus arm). Read-only:
// do not edit. Signatures only; bodies are the agent's task.
// Clause ids C1-C7 are shared across the skott, rt and verus
// contract files of this task.

// C1: the band index never exceeds 4.
// C2: a value is below 10 exactly when its band is 0.
// C3: a value is below 20 exactly when its band is at most 1.
// C4: a value is below 27 exactly when its band is at most 2.
// C5: a value is below 33 exactly when its band is at most 3.
// C6: a value is at least 33 exactly when its band is 4.
// C7: the line parse is the exact decimal fold: the value is the
//     running decimal accumulator pinned at 4294967295 from the
//     first digit that would cross the u32 ceiling, and ok is
//     false from that digit on (and on any non-digit).

pub fn band_of(v: u32) -> (verus_out: u32)
    ensures
        // C1
        verus_out <= 4,
        // C2
        (v < 10) == (verus_out == 0),
        // C3
        (v < 20) == (verus_out <= 1),
        // C4
        (v < 27) == (verus_out <= 2),
        // C5
        (v < 33) == (verus_out <= 3),
        // C6
        (v >= 33) == (verus_out == 4);

pub fn read_temp(line: &[u8]) -> (verus_out: (u32, bool))
    ensures
        // C7
        (verus_out.0 as nat, verus_out.1) == reading(line@);

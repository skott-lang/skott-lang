// Frozen contract attachment for hexsum (verus arm). Read-only:
// do not edit. Signatures only; bodies are the agent's task.
// Clause ids C1-C5 are shared across the skott, rt and verus
// contract files of this task.

// C1: a hex digit's value is at most 15.
// C2: a byte from '0' to '9' is a hex digit worth b - 48.
// C3: a byte from 'a' to 'f' is a hex digit worth b - 87.
// C4: a byte from 'A' to 'F' is a hex digit worth b - 55.
// C5: the line parse is the exact base-16 fold: the value is the
//     running accumulator pinned at 4294967295 and ok false once
//     the accumulator before a step exceeds 268435455, and ok is
//     false on any non-hex byte from that byte on.

pub fn hex_digit(b: u8) -> (verus_out: (u32, bool))
    ensures
        // C1
        verus_out.0 <= 15,
        // C2
        (48 <= b && b <= 57) ==> verus_out.1 && (verus_out.0 as int) == (b as int - 48),
        // C3
        (97 <= b && b <= 102) ==> verus_out.1 && (verus_out.0 as int) == (b as int - 87),
        // C4
        (65 <= b && b <= 70) ==> verus_out.1 && (verus_out.0 as int) == (b as int - 55);

pub fn parse_hex(line: &[u8]) -> (verus_out: (u32, bool))
    ensures
        // C5
        (verus_out.0 as nat, verus_out.1) == hex_folded(line@);

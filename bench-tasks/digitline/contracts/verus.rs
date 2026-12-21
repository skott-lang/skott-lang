// Frozen contract attachment for digitline (verus arm). Read-only:
// do not edit. Signatures only; bodies are the agent's task.
// Clause ids C1-C2 are shared across the skott, rt and verus
// contract files of this task.

// C1: a digit bucket count never exceeds the input length.
// C2: the other-byte count never exceeds the input length.

pub fn count_digit(text: &[u8], digit: u8) -> (verus_out: usize)
    ensures
        // C1
        verus_out <= text.len();

pub fn count_other(text: &[u8]) -> (verus_out: usize)
    ensures
        // C2
        verus_out <= text.len();

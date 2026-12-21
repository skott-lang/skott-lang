// Frozen contract attachment for fee (verus arm). Read-only:
// do not edit. Signatures only; bodies are the agent's task.
// Clause ids C1-C4 are shared across the skott, rt and verus
// contract files of this task.

// C1: the fee never exceeds the cap.
// C2: the fee never exceeds the amount.
// C3: when the uncapped fee fits under the cap, the fee is the
//     uncapped fee amount * bps / 10000 (floor division).
// C4: when the uncapped fee exceeds the cap, the fee is the cap.

pub fn fee_of(amount: u64, bps: u64, cap: u64) -> (verus_out: u64)
    requires
        amount <= 4294967295,
        bps <= 10000,
    ensures
        // C1
        verus_out <= cap,
        // C2
        verus_out <= amount,
        // C3
        (amount * bps / 10000 <= cap) == (verus_out == amount * bps / 10000),
        // C4
        cap < amount * bps / 10000 ==> verus_out == cap;

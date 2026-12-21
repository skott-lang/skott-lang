// fee reference (verus arm): verified core fee_of; the argument
// parsing and printing in main are unverified glue (the same shape
// as the rt/skott arms' unconfined main).
use vstd::prelude::*;

verus! {

use vstd::arithmetic::mul::lemma_mul_is_distributive_sub_other_way;

pub proof fn lemma_mul_le_right(x: int, b: int, d: int)
    requires 0 <= x, 0 <= b, b <= d,
    ensures x * b <= x * d,
    decreases x,
{
    if x > 0 {
        lemma_mul_le_right(x - 1, b, d);
        lemma_mul_is_distributive_sub_other_way(b, x, 1);
        lemma_mul_is_distributive_sub_other_way(d, x, 1);
        assert((x - 1) * b + b == x * b);
        assert((x - 1) * d + d == x * d);
    }
}

pub proof fn lemma_mul_le_left(a: int, c: int, d: int)
    requires 0 <= a, a <= c, 0 <= d,
    ensures a * d <= c * d,
    decreases c - a,
{
    if a < c {
        lemma_mul_le_left(a, c - 1, d);
        lemma_mul_is_distributive_sub_other_way(d, c, 1);
        assert((c - 1) * d + d == c * d);
        assert(a * d <= (c - 1) * d + d);
    }
}

pub proof fn lemma_mul_le_mono(a: int, b: int, c: int, d: int)
    requires 0 <= a, a <= c, 0 <= b, b <= d,
    ensures a * b <= c * d,
{
    lemma_mul_le_right(a, b, d);
    lemma_mul_le_left(a, c, d);
}

pub fn fee_of(amount: u64, bps: u64, cap: u64) -> (verus_out: u64)
    requires
        amount <= 4294967295,
        bps <= 10000,
    ensures
        verus_out <= cap,
        verus_out <= amount,
        (amount * bps / 10000 <= cap) == (verus_out == amount * bps / 10000),
        cap < amount * bps / 10000 ==> verus_out == cap,
{
    proof {
        assert(amount * bps <= 4294967295 * 10000) by {
            lemma_mul_le_mono(amount as int, bps as int, 4294967295, 10000);
        }
        assert(amount * bps / 10000 <= amount) by {
            lemma_mul_le_mono(amount as int, bps as int, amount as int, 10000);
        }
    }
    let raw = amount * bps / 10000;
    let verus_out = if raw > cap { cap } else { raw };
    assert((amount * bps / 10000 <= cap) == (verus_out == amount * bps / 10000));
    assert(cap < amount * bps / 10000 ==> verus_out == cap);
    verus_out
}

} // verus!

fn parse_arg(text: &[u8]) -> (u32, bool) {
    let mut total: u64 = 0;
    let mut good = true;
    for &b in text {
        if good && b >= 48 && b <= 57 {
            let d = (b as u64).saturating_sub(48);
            if total > 429496729 || (total == 429496729 && d > 5) {
                total = 4294967295;
                good = false;
            } else {
                total = total * 10 + d;
            }
        } else {
            good = false;
        }
    }
    (total as u32, good)
}

fn main() {
    let mut arguments = std::env::args();
    let _program = arguments.next();
    let amount_b = arguments.next();
    let bps_b = arguments.next();
    let cap_b = arguments.next();
    let extra = arguments.next();
    let usage = || {
        eprintln!("usage: fee <amount_cents> <bps> <cap_cents>");
        std::process::exit(2);
    };
    if extra.is_some() {
        usage();
    }
    let (amount, bps, cap) = match (amount_b, bps_b, cap_b) {
        (Some(a), Some(b), Some(c)) => {
            let pa = parse_arg(a.as_bytes());
            let pb = parse_arg(b.as_bytes());
            let pc = parse_arg(c.as_bytes());
            if !pa.1 || a.is_empty() || !pb.1 || b.is_empty() || !pc.1 || c.is_empty() {
                usage();
            }
            (pa.0 as u64, pb.0 as u64, pc.0 as u64)
        }
        _ => usage(),
    };
    if bps > 10000 {
        usage();
    }
    println!("fee={}", fee_of(amount, bps, cap));
}

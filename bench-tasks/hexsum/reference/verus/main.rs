// hexsum reference (verus arm): verified cores hex_digit and
// parse_hex (exact spec fold); stdin glue in main is unverified.
use vstd::prelude::*;
use std::io::Read;

verus! {

pub fn hex_digit(b: u8) -> (verus_out: (u32, bool))
    ensures
        verus_out.0 <= 15,
        (48 <= b && b <= 57) ==> verus_out.1 && (verus_out.0 as int) == (b as int - 48),
        (97 <= b && b <= 102) ==> verus_out.1 && (verus_out.0 as int) == (b as int - 87),
        (65 <= b && b <= 70) ==> verus_out.1 && (verus_out.0 as int) == (b as int - 55),
{
    if b >= 48 && b <= 57 {
        ((b - 48) as u32, true)
    } else if b >= 97 && b <= 102 {
        ((b - 87) as u32, true)
    } else if b >= 65 && b <= 70 {
        ((b - 55) as u32, true)
    } else {
        (0, false)
    }
}

pub open spec fn hex_val(b: u8) -> (nat, bool) {
    if 47 < b && b < 58 {
        ((b - 48) as nat, true)
    } else if 96 < b && b < 103 {
        ((b - 87) as nat, true)
    } else if 64 < b && b < 71 {
        ((b - 55) as nat, true)
    } else {
        (0, false)
    }
}

pub open spec fn hex_step(st: (nat, bool), b: u8) -> (nat, bool) {
    if st.1 && hex_val(b).1 && !(268435455 < st.0) {
        (st.0 * 16 + hex_val(b).0, true)
    } else if st.1 && hex_val(b).1 {
        (4294967295, false)
    } else {
        (st.0, false)
    }
}

pub open spec fn hex_scan(st: (nat, bool), s: Seq<u8>) -> (nat, bool)
    decreases s.len(),
{
    if s.len() == 0 { st } else { hex_scan(hex_step(st, s[0]), s.drop_first()) }
}

pub open spec fn hex_folded(s: Seq<u8>) -> (nat, bool) {
    hex_scan((0, true), s)
}

fn go(line: &[u8], i: usize, acc: u64, ok: bool) -> (verus_out: (u32, bool))
    requires
        i <= line.len(),
        acc <= 4294967295,
    ensures
        (verus_out.0 as nat, verus_out.1)
            == hex_scan((acc as nat, ok), line@.subrange(i as int, line.len() as int)),
    decreases line.len() - i,
{
    if i >= line.len() {
        (acc as u32, ok)
    } else {
        let b = line[i];
        let (d, is_hex): (u32, bool) = if b >= 48 && b <= 57 {
            ((b - 48) as u32, true)
        } else if b >= 97 && b <= 102 {
            ((b - 87) as u32, true)
        } else if b >= 65 && b <= 70 {
            ((b - 55) as u32, true)
        } else {
            (0, false)
        };
        let (acc2, ok2): (u64, bool) = if ok && is_hex {
            if acc > 268435455 {
                (4294967295, false)
            } else {
                (acc * 16 + d as u64, true)
            }
        } else {
            (acc, false)
        };
        proof {
            assert(hex_step((acc as nat, ok), b) == (acc2 as nat, ok2));
            assert(hex_scan((acc as nat, ok), line@.subrange(i as int, line.len() as int))
                == hex_scan(hex_step((acc as nat, ok), b), line@.subrange(i as int, line.len() as int).drop_first()));
            seq_eq_drop(line@, i as int);
        }
        go(line, i + 1, acc2, ok2)
    }
}

pub proof fn seq_eq_drop(s: Seq<u8>, i: int)
    requires 0 <= i < s.len(),
    ensures s.subrange(i, s.len() as int).drop_first() == s.subrange(i + 1, s.len() as int),
{
    assert forall|j: int| 0 <= j < s.subrange(i + 1, s.len() as int).len()
        implies s.subrange(i, s.len() as int).drop_first()[j] == s.subrange(i + 1, s.len() as int)[j]
    by {
        assert(s.subrange(i, s.len() as int).drop_first()[j] == s.subrange(i, s.len() as int)[j + 1]);
    }
}

pub fn parse_hex(line: &[u8]) -> (verus_out: (u32, bool))
    ensures (verus_out.0 as nat, verus_out.1) == hex_folded(line@),
{
    proof {
        assert(line@.subrange(0, line.len() as int) == line@) by {
            assert forall|j: int| 0 <= j < line.len() implies line@.subrange(0, line.len() as int)[j] == line@[j] by {
                assert(line@.subrange(0, line.len() as int)[j] == line@[j]);
            }
        }
    }
    go(line, 0, 0, true)
}

pub fn saturating_sum(values: &[u32]) -> (verus_out: u64)
    ensures verus_out <= values.len() * 4294967295,
{
    let mut total: u64 = 0;
    let mut i: usize = 0;
    while i < values.len()
        invariant
            i <= values.len(),
            total <= i * 4294967295,
        decreases values.len() - i,
    {
        total = total.saturating_add(values[i] as u64);
        i = i + 1;
    }
    total
}

} // verus!

fn main() {
    let mut all = String::new();
    match std::io::stdin().read_to_string(&mut all) {
        Ok(_) => {}
        Err(_) => {
            eprintln!("hexsum: failed to read stdin");
            std::process::exit(2);
        }
    }
    let mut values: Vec<u32> = Vec::new();
    let mut invalid: u64 = 0;
    for line in all.lines() {
        let bytes = line.as_bytes();
        let (value, ok) = parse_hex(bytes);
        if ok && !bytes.is_empty() {
            values.push(value);
        } else {
            invalid = invalid.saturating_add(1);
        }
    }
    let valid = values.len();
    println!("sum={} valid={valid} invalid={invalid}", saturating_sum(values.as_slice()));
}

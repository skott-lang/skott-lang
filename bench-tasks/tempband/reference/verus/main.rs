// tempband reference (verus arm): verified cores band_of and
// read_temp (exact spec fold); stdin glue in main is unverified.
use vstd::prelude::*;
use std::io::Read;

verus! {

pub fn band_of(v: u32) -> (verus_out: u32)
    ensures
        verus_out <= 4,
        (v < 10) == (verus_out == 0),
        (v < 20) == (verus_out <= 1),
        (v < 27) == (verus_out <= 2),
        (v < 33) == (verus_out <= 3),
        (v >= 33) == (verus_out == 4),
{
    if v < 10 { 0 } else if v < 20 { 1 } else if v < 27 { 2 } else if v < 33 { 3 } else { 4 }
}

pub open spec fn digit_ok(b: u8) -> bool {
    47 < b && b < 58
}

pub open spec fn step_digits(st: (nat, bool), b: u8) -> (nat, bool) {
    if st.1 && digit_ok(b)
        && !(429496729 < st.0)
        && !(st.0 == 429496729 && 5 < (b - 48) as nat)
    {
        (st.0 * 10 + (b - 48) as nat, true)
    } else if st.1 && digit_ok(b) {
        (4294967295, false)
    } else {
        (st.0, false)
    }
}

pub open spec fn scan_digits(st: (nat, bool), s: Seq<u8>) -> (nat, bool)
    decreases s.len(),
{
    if s.len() == 0 { st } else { scan_digits(step_digits(st, s[0]), s.drop_first()) }
}

pub open spec fn reading(s: Seq<u8>) -> (nat, bool) {
    scan_digits((0, true), s)
}

fn go(line: &[u8], i: usize, acc: u64, ok: bool) -> (verus_out: (u32, bool))
    requires
        i <= line.len(),
        acc <= 4294967295,
    ensures
        (verus_out.0 as nat, verus_out.1)
            == scan_digits((acc as nat, ok), line@.subrange(i as int, line.len() as int)),
    decreases line.len() - i,
{
    if i >= line.len() {
        (acc as u32, ok)
    } else {
        let b = line[i];
        let (acc2, ok2): (u64, bool) = if ok && b >= 48 && b <= 57 {
            let d = (b as u64).saturating_sub(48);
            if acc > 429496729 || (acc == 429496729 && d > 5) {
                (4294967295, false)
            } else {
                (acc * 10 + d, true)
            }
        } else {
            (acc, false)
        };
        proof {
            assert(step_digits((acc as nat, ok), b) == (acc2 as nat, ok2));
            assert(scan_digits((acc as nat, ok), line@.subrange(i as int, line.len() as int))
                == scan_digits(step_digits((acc as nat, ok), b), line@.subrange(i as int, line.len() as int).drop_first()));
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

pub fn read_temp(line: &[u8]) -> (verus_out: (u32, bool))
    ensures (verus_out.0 as nat, verus_out.1) == reading(line@),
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

} // verus!

fn main() {
    let mut all = String::new();
    match std::io::stdin().read_to_string(&mut all) {
        Ok(_) => {}
        Err(_) => {
            eprintln!("tempband: failed to read stdin");
            std::process::exit(2);
        }
    }
    let (mut freezing, mut cold, mut cool, mut warm, mut hot, mut invalid) =
        (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
    for line in all.lines() {
        let bytes = line.as_bytes();
        let (value, ok) = read_temp(bytes);
        if ok && !bytes.is_empty() {
            match band_of(value) {
                0 => freezing = freezing.saturating_add(1),
                1 => cold = cold.saturating_add(1),
                2 => cool = cool.saturating_add(1),
                3 => warm = warm.saturating_add(1),
                _ => hot = hot.saturating_add(1),
            }
        } else {
            invalid = invalid.saturating_add(1);
        }
    }
    println!("freezing={freezing} cold={cold} cool={cool} warm={warm} hot={hot} invalid={invalid}");
}

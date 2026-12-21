// clampval reference (verus arm): verified core clamp_to; stdin
// line splitting/parsing and printing in main are unverified glue.
use vstd::prelude::*;
use std::io::Read;

verus! {

pub fn clamp_to(v: u32, lo: u32, hi: u32) -> (verus_out: u32)
    requires lo <= hi,
    ensures
        lo <= verus_out,
        verus_out <= hi,
        (v < lo) == (verus_out == lo && v < lo),
        (hi < v) == (verus_out == hi && hi < v),
        (lo <= v && v <= hi) == (verus_out == v && lo <= v && v <= hi),
{
    if v < lo { lo } else if v > hi { hi } else { v }
}

} // verus!

fn scan_line(line: &[u8]) -> (u32, bool) {
    let mut acc: u64 = 0;
    let mut valid = true;
    for &b in line {
        if valid && b >= 48 && b <= 57 {
            let d = (b as u64).saturating_sub(48);
            if acc > 429496729 || (acc == 429496729 && d > 5) {
                acc = 4294967295;
                valid = false;
            } else {
                acc = acc * 10 + d;
            }
        } else {
            valid = false;
        }
    }
    (acc as u32, valid)
}

fn main() {
    let mut arguments = std::env::args();
    let _program = arguments.next();
    let lo_b = arguments.next();
    let hi_b = arguments.next();
    let extra = arguments.next();
    let usage = || {
        eprintln!("usage: clampval <lo> <hi>");
        std::process::exit(2);
    };
    if extra.is_some() {
        usage();
    }
    let (lo, hi) = match (lo_b, hi_b) {
        (Some(l), Some(h)) => {
            let pl = scan_line(l.as_bytes());
            let ph = scan_line(h.as_bytes());
            if !pl.1 || l.is_empty() || !ph.1 || h.is_empty() {
                usage();
            }
            (pl.0, ph.0)
        }
        _ => usage(),
    };
    if lo > hi {
        usage();
    }
    let mut all = String::new();
    match std::io::stdin().read_to_string(&mut all) {
        Ok(_) => {}
        Err(_) => {
            eprintln!("clampval: failed to read stdin");
            std::process::exit(2);
        }
    }
    let mut invalid: u64 = 0;
    for line in all.lines() {
        let bytes = line.as_bytes();
        let (value, ok) = scan_line(bytes);
        if ok && !bytes.is_empty() {
            println!("{}", clamp_to(value, lo, hi));
        } else {
            invalid = invalid.saturating_add(1);
        }
    }
    println!("invalid={invalid}");
}

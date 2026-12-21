// digitline reference (verus arm): verified counting cores;
// stdin reading and printing in main are unverified glue.
use vstd::prelude::*;
use std::io::Read;

verus! {

pub fn count_digit(text: &[u8], digit: u8) -> (verus_out: usize)
    ensures verus_out <= text.len(),
{
    let mut n: usize = 0;
    let mut i: usize = 0;
    while i < text.len()
        invariant
            i <= text.len(),
            n <= i,
        decreases text.len() - i,
    {
        if text[i] == digit {
            n = n + 1;
        }
        i = i + 1;
    }
    n
}

pub fn count_other(text: &[u8]) -> (verus_out: usize)
    ensures verus_out <= text.len(),
{
    let mut n: usize = 0;
    let mut i: usize = 0;
    while i < text.len()
        invariant
            i <= text.len(),
            n <= i,
        decreases text.len() - i,
    {
        if text[i] < 48 || text[i] > 57 {
            n = n + 1;
        }
        i = i + 1;
    }
    n
}

} // verus!

fn main() {
    let mut bytes: Vec<u8> = Vec::new();
    match std::io::stdin().read_to_end(&mut bytes) {
        Ok(_) => {}
        Err(_) => {
            eprintln!("digitline: failed to read stdin");
            std::process::exit(2);
        }
    }
    let slice = bytes.as_slice();
    println!(
        "d0={} d1={} d2={} d3={} d4={} d5={} d6={} d7={} d8={} d9={} other={}",
        count_digit(slice, 48),
        count_digit(slice, 49),
        count_digit(slice, 50),
        count_digit(slice, 51),
        count_digit(slice, 52),
        count_digit(slice, 53),
        count_digit(slice, 54),
        count_digit(slice, 55),
        count_digit(slice, 56),
        count_digit(slice, 57),
        count_other(slice)
    );
}

# clampval

<!-- BEGIN TASK -->
Write a CLI program named `clampval` that takes exactly two decimal u32 arguments, lo and hi, with lo not greater than hi, then reads standard input one decimal integer per line and prints each valid value clamped into [lo, hi] on its own line, followed by a final line `invalid=N` counting the invalid lines. A valid line is a non-empty run of decimal digits (one trailing carriage return ignored, leading zeros accepted) fitting in u32; empty lines, lines with any non-digit byte, and values above 4294967295 are invalid and print nothing. The final line counts even without a trailing newline, and a trailing newline does not add an empty line; empty stdin prints only `invalid=0`. On usage errors — wrong argument count, a malformed argument, or lo greater than hi — print nothing to standard output, print a usage line to standard error, and exit 2; exit 2 also when stdin cannot be read.
<!-- END TASK -->

Contract shape: arithmetic bounds. The frozen contract attachment
(clauses C1-C5) is authoritative: a clamped result always lies in
[lo, hi] (C1, C2), and it is lo below the range, hi above it, and
the value itself inside it (C3-C5).

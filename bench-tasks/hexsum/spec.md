# hexsum

<!-- BEGIN TASK -->
Write a CLI program named `hexsum` that reads hexadecimal integers from standard input, one per line, and prints exactly one line: `sum=N valid=N invalid=N`. A valid line is a non-empty run of hex digits (0-9, a-f, A-F; one trailing carriage return ignored) whose value fits in u32; the sum is the saturating u64 sum of the valid values. Empty lines, lines containing any non-hex byte, and values above 4294967295 are invalid. The final line counts even without a trailing newline, and a trailing newline at end of input does not add an empty line. Exit 0 on success and 2 when stdin cannot be read.
<!-- END TASK -->

Contract shape: parsing/validation. The frozen contract attachment
(clauses C1-C5) is authoritative: a hex digit's value is at most 15
(C1) and is fixed by its range (C2-C4), and the line parse is the
exact base-16 fold of C5 (value pinned at 4294967295 with ok=false
once the accumulator would cross the u32 ceiling).

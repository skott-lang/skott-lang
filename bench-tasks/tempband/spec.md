# tempband

<!-- BEGIN TASK -->
Write a CLI program named `tempband` that reads temperature readings from standard input, one decimal integer per line, and prints exactly one line: `freezing=N cold=N cool=N warm=N hot=N invalid=N`. A valid reading is a non-empty run of decimal digits (one trailing carriage return ignored, leading zeros accepted) whose value fits in u32; bands are freezing below 10, cold 10 to 19, cool 20 to 26, warm 27 to 32, and hot 33 or above. Empty lines, lines containing any non-digit byte, and values above 4294967295 are invalid and only increase the invalid count. The final line counts even without a trailing newline, and a trailing newline at end of input does not add an empty line. Exit 0 on success and 2 when stdin cannot be read.
<!-- END TASK -->

Contract shape: parsing/validation. The frozen contract attachment
(clauses C1-C7) is authoritative: a valid reading's band is fixed by
C2-C6, the band index never exceeds the cold-to-hot range (C1), and
the reading parse is the exact digit fold of C7 (value pinned at
4294967295 with ok=false on the digit that crosses the u32 ceiling).

# fee

<!-- BEGIN TASK -->
Write a CLI program named `fee` that takes exactly three decimal u32 arguments, amount_cents, bps, and cap_cents, and prints exactly one line `fee=N` where N is min(amount_cents * bps / 10000, cap_cents) computed with integer floor division. Arguments are non-empty decimal digit strings fitting in u32 (leading zeros accepted); a bps above 10000 is a usage error. On any usage error — wrong argument count, a malformed or out-of-range argument, or bps above 10000 — print nothing to standard output, print a usage line to standard error, and exit 2. On success exit 0. The program reads nothing from standard input.
<!-- END TASK -->

Contract shape: arithmetic bounds. The frozen contract attachment
(clauses C1-C4) is authoritative: the fee never exceeds the cap
(C1) or the amount (C2), and it equals the uncapped fee exactly
when the uncapped fee does not exceed the cap (C3, C4).

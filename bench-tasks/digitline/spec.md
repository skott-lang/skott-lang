# digitline

<!-- BEGIN TASK -->
Write a CLI program named `digitline` that reads all of standard input as raw bytes and prints exactly one line: `d0=N d1=N d2=N d3=N d4=N d5=N d6=N d7=N d8=N d9=N other=N`. Bucket dk counts the bytes equal to ASCII digit k; every other byte — letters, whitespace, newlines, NUL bytes, and non-UTF-8 bytes — increments other. Empty input prints all zeros. Exit 0 on success and 2 when stdin cannot be read. The program ignores its arguments.
<!-- END TASK -->

Contract shape: collection invariants. The frozen contract
attachment (clauses C1-C2) is authoritative: each bucket count and
the other count are bounded by the input length (C1, C2), and the
ten digit buckets plus other sum to the input length.

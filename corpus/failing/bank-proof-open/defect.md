# bank-proof-open

Add a false ensures (result <= 1) to Bank::open, which returns the account count.

Build: `bazel build //tests/skott_s3/bank:bank` on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56.

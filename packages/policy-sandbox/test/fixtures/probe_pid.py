#!/usr/bin/env python3
"""AC3 native probe: the PID namespace must be isolated — `ps` inside
shows only the sandbox's own few processes with small namespace PIDs,
never host processes. Exit 0 = isolated."""
import os
import sys

pids = sorted(int(n) for n in os.listdir("/proc") if n.isdigit())
own = os.getpid()
print(f"PIDS {pids} OWN {own}")
if own >= 100:
    print("PID_NOT_NAMESPACED unexpectedly")
    sys.exit(1)
if len(pids) > 6:
    print("TOO_MANY_PROCESSES unexpectedly")
    sys.exit(1)
print("PID_NS_ISOLATED")
sys.exit(0)

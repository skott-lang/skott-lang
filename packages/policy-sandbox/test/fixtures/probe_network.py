#!/usr/bin/env python3
"""AC3 native probe: a TCP connect to a non-loopback address must FAIL
inside the sandbox (--unshare-net). Exit 0 = denial observed (good),
exit 1 = outbound connect unexpectedly succeeded."""
import socket
import sys

try:
    sock = socket.create_connection(("192.0.2.1", 81), timeout=3)
except OSError as exc:
    print(f"NETWORK_DENIED {type(exc).__name__}: {exc}")
    sys.exit(0)
sock.close()
print("NETWORK_ALLOWED unexpectedly")
sys.exit(1)

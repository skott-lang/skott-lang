#!/usr/bin/env python3
"""AC7 harness: runs INSIDE one sandbox invocation (one process tree).
Starts a server, then curl (when present) and a python client against
127.0.0.1 — bind+connect on the private loopback must SUCCEED under
--unshare-net — and an outbound connect to a non-loopback address must
FAIL. Exit 0 = loopback ok + outbound denied."""
import fcntl
import shutil
import socket
import struct
import subprocess
import sys

SERVER = (
    "import socket, sys\n"
    "want = int(sys.argv[1])\n"
    "s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)\n"
    "s.settimeout(15)\n"
    "s.bind(('127.0.0.1', 0))\n"
    "s.listen(4)\n"
    "print(s.getsockname()[1], flush=True)\n"
    "for _ in range(want):\n"
    "    c, _ = s.accept()\n"
    "    data = c.recv(64)\n"
    "    if data.startswith(b'GET '):\n"
    "        body = b'pong-http'\n"
    "        c.sendall(b'HTTP/1.1 200 OK\\r\\nContent-Length: ' + str(len(body)).encode() + b'\\r\\nConnection: close\\r\\n\\r\\n' + body)\n"
    "    else:\n"
    "        c.sendall(b'pong:' + data)\n"
    "    c.close()\n"
    "s.close()\n"
)


def bring_lo_up():
    # A fresh net namespace starts with lo down; raising it needs
    # CAP_NET_ADMIN over the namespace, which --cap-drop ALL removes.
    # Loopback delivery to a bound 127.0.0.1 socket still works on the
    # probe kernels (r38 5.15, r141 7.0; E03-S01), so record and proceed.
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        ifreq = struct.pack("16sH", b"lo", 0x1 | 0x40)  # IFF_UP|IFF_RUNNING
        fcntl.ioctl(s, 0x8914, ifreq.ljust(32, b"\0"))  # SIOCSIFFLAGS
        s.close()
        print("LO_UP_OK")
    except OSError as exc:
        print(f"LO_UP_UNAVAILABLE {exc}")


def main():
    bring_lo_up()
    curl = shutil.which("curl")
    want = 2 if curl is not None else 1
    server = subprocess.Popen(
        [sys.executable, "-c", SERVER, str(want)],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    port_line = server.stdout.readline() if server.stdout else ""
    try:
        port = int(port_line.strip())
    except ValueError:
        print(f"SERVER_NO_PORT {port_line!r}")
        server.kill()
        return 1
    print(f"SERVER_PORT {port}")
    ok = True
    if curl is not None:
        proc = subprocess.run(
            [curl, "-s", "--max-time", "5", f"http://127.0.0.1:{port}/"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        print(f"CURL_EXIT {proc.returncode} BODY {proc.stdout.strip()[:64]!r}")
        if proc.returncode == 0 and proc.stdout.strip() == "pong-http":
            print("LOOPBACK_CURL_OK")
        else:
            print("LOOPBACK_CURL_FAILED")
            ok = False
    else:
        print("CURL_ABSENT")
    try:
        cli = socket.create_connection(("127.0.0.1", port), timeout=5)
        cli.sendall(b"ping")
        data = cli.recv(64)
        cli.close()
        if data == b"pong:ping":
            print("LOOPBACK_CLIENT_OK")
        else:
            print(f"LOOPBACK_CLIENT_BAD {data!r}")
            ok = False
    except OSError as exc:
        print(f"LOOPBACK_CLIENT_FAILED {exc}")
        ok = False
    try:
        server.wait(timeout=5)
    except subprocess.TimeoutExpired:
        server.kill()
        ok = False
    try:
        sock = socket.create_connection(("192.0.2.1", 81), timeout=3)
        sock.close()
        print("OUTBOUND_ALLOWED unexpectedly")
        ok = False
    except OSError as exc:
        print(f"OUTBOUND_DENIED {type(exc).__name__}")
    print("LOOPBACK_HARNESS_OK" if ok else "LOOPBACK_HARNESS_FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

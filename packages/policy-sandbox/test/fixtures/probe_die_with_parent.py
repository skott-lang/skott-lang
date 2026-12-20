#!/usr/bin/env python3
"""AC3 native probe (--die-with-parent). Runs OUTSIDE the sandbox on a
Linux host: argv after `--` is the bwrap argv (from buildSandboxArgv).
An intermediate parent process owns bwrap; when that parent is killed,
bwrap must kill its command (the sleep). Exit 0 = command died with
parent. Without --die-with-parent bwrap is reparented and the sleep
survives, so this fails on an argv missing the flag.

The command PID is found by walking bwrap's descendants (bwrap 0.6's
--info-fd child-pid is its monitor fork, not the command)."""
import os
import signal
import subprocess
import sys
import tempfile
import time

sep = sys.argv.index("--")
template = sys.argv[sep + 1:]
if not template:
    print("FAIL no bwrap argv given")
    sys.exit(1)
# Drop the template's own inner command (after bwrap's `--` separator):
# the fixture supplies its own sleep command instead.
if "--" in template:
    template = template[: template.index("--") + 1]
else:
    template = template + ["--"]

tmp = tempfile.mkdtemp(prefix="skott-dwp-")
pid_path = os.path.join(tmp, "bwrap.pid")

middle = os.fork()
if middle == 0:  # intermediate parent of bwrap
    try:
        proc = subprocess.Popen(
            template + ["/bin/sh", "-c", "exec sleep 60"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with open(pid_path, "w") as fh:
            fh.write(str(proc.pid))
        proc.wait()
    finally:
        os._exit(0)


def descendants(root):
    kids = {}
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            with open(f"/proc/{name}/stat") as fh:
                ppid = int(fh.read().rsplit(") ", 1)[1].split()[1])
            with open(f"/proc/{name}/cmdline", "rb") as fh:
                cmd = fh.read().replace(b"\0", b" ").decode(errors="replace").strip()
        except (OSError, ValueError, IndexError):
            continue
        kids.setdefault(ppid, []).append((int(name), cmd))
    out = []
    stack = [root]
    while stack:
        parent = stack.pop()
        for pid, cmd in kids.get(parent, []):
            out.append((pid, cmd))
            stack.append(pid)
    return out


def alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as fh:
            state = fh.read().rsplit(") ", 1)[1].split()[0]
        return state != "Z"
    except (OSError, IndexError):
        return False


result = 1
bwrap_pid = None
tree = []
try:
    deadline = time.time() + 10
    while time.time() < deadline and bwrap_pid is None:
        try:
            with open(pid_path) as fh:
                bwrap_pid = int(fh.read().strip())
        except (OSError, ValueError):
            time.sleep(0.1)
    # Wait until the sleep descendant appears.
    deadline = time.time() + 10
    while time.time() < deadline:
        found = [(p, c) for p, c in descendants(bwrap_pid) if "sleep 60" in c] if bwrap_pid else []
        # Prefer the sleep process itself over bwrap's monitor fork
        # (whose argv also contains the command string).
        sleeps = [(p, c) for p, c in found if c.split()[:1] in (["sleep"], ["/bin/sleep"], ["/usr/bin/sleep"])]
        tree = sleeps or found
        if tree:
            break
        time.sleep(0.1)
    print(f"BWRAP_PID {bwrap_pid} TREE {tree}")
    if tree and alive(tree[0][0]):
        os.kill(middle, signal.SIGKILL)  # bwrap's parent dies
        target = tree[0][0]
        deadline = time.time() + 5
        while time.time() < deadline and alive(target):
            time.sleep(0.1)
        if not alive(target):
            print("DIE_WITH_PARENT_OK")
            result = 0
        else:
            print("CHILD_SURVIVED_PARENT unexpectedly")
    else:
        print("FAIL sleep descendant not alive before parent kill")
except Exception as exc:  # noqa: BLE001 - probe must report, not crash silently
    print(f"FAIL probe error: {exc!r}")
finally:
    for pid, _cmd in tree:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
    if bwrap_pid:
        for pid, _cmd in descendants(bwrap_pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        try:
            os.kill(bwrap_pid, signal.SIGKILL)
        except OSError:
            pass
    try:
        os.kill(middle, signal.SIGKILL)
    except OSError:
        pass
sys.exit(result)

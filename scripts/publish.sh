#!/usr/bin/env bash
# publish.sh — build the PUBLIC history of this repo from a fresh clone of
# the local repo and (with --push) push it to github.com/skott-lang/skott-lang.
# The local repo is never rewritten: all filtering happens in a temp clone.
#
#   scripts/publish.sh [--dry-run] [source]   # filter + scan, print result (default)
#   scripts/publish.sh --push [source]        # filter + scan, then push (clean scan only)
#
# [source] defaults to the repo containing this script. Publishing is of the
# source repo's COMMITTED main HEAD; uncommitted work is not included.
#
# Internal-only paths cut from the public history (--invert-paths), so they
# never ship even though they exist in local history:
#   .iftech/               internal harness state, specs, reviews, handoffs
#   .playwright-cli/       browser-probe artifacts
#   .playwright-mcp/       browser-probe artifacts
#   .skott/                local run state
#   .cache/                local caches (incl. any originals-cache mirror)
#   **/__pycache__/        python bytecode (incl. scripts/__pycache__/)
#   .metadata_never_index  local indexer marker
#   CLAUDE.md              auto-generated internal agent context (stale,
#                          points at .iftech/; regenerated locally as needed)
#   jeeves/train/data/pairs.jsonl
#                          verbatim upstream-derived training data; committed
#                          once (25902e9), replaced by pairs.manifest.json +
#                          a regeneration recipe, never published
#
# Commit messages are rewritten by a message callback that replaces internal
# harness persona/tool names with neutral words (ironman/spiderman/thor/
# heimdall/blackwidow -> builder, hawkeye -> reviewer, wanda -> designer,
# avengers -> team, cap-review -> design review, iftech -> internal), so no
# franchise name ships in the public history. Author/committer identities
# and dates are preserved, so the filter is deterministic: running twice on
# the same input produces identical commit hashes, and a later run (with new
# local commits appended) fast-forwards the public branch.
#
# Tree redactions (file-info callback, filename-aware):
#   - /Users/nutoan -> ~ and /home/skott -> ~skott in every non-binary blob.
#     (Decided per hit: these are log-output paths in gate docs, safe to
#     generalize; scripts/r38-gate.sh candidate paths become ~skott/... in
#     the public copy — that script is dev-host tooling, its public copy is
#     approximate by design.)
#   - Persona words -> neutral words in every non-binary blob EXCEPT
#     corpus/programs/** (upstream-derived test data: e.g. the name "Wanda"
#     in the grades program is ordinary data there and must stay byte-exact
#     for the golden tests) and EXCEPT scripts/publish.sh itself (this
#     script necessarily contains the literal patterns it hunts; the scan
#     below exempts that one path for persona/home patterns only).
#
# Fail-closed scan, run after filtering; ANY hit aborts before push. The
# scan covers the filtered HEAD tree, EVERY blob reachable in the filtered
# history (git rev-list --objects --all + git cat-file --batch -- a secret
# committed and later removed would otherwise ship unscanned), and all
# commit messages:
#   - secret shapes: PRIVATE KEY blocks, ghp_/gho_/... tokens (36+ chars),
#     github_pat_ (22+), AKIA[0-9A-Z]{16}, xox[baprs]- tokens,
#     sk-/sk-proj- keys (32+), api_key/access_token/client_secret values.
#     Documented non-hits: packages/cli/test/cli-surface.test.ts is the
#     secret-detector's own test; its AKIA-shaped and ghp_-shaped inputs are
#     synthetic fixtures (the ghp_ one is 24 chars, real classic PATs are
#     36, below the length threshold; the AKIA one — the AWS documentation
#     example value — is exempted only for that one match in that
#     one file; any other AKIA match, even in that file, fails). Any other
#     file matching these shapes still fails. The same patterns and scoped
#     exemptions apply to every historical blob, not just the HEAD tree.
#   - persona words (word-boundary, case-insensitive) in tree files and
#     historical blobs outside corpus/programs/** (scripts/publish.sh
#     exempt for persona/home only), checked as raw bytes so binary blobs
#     are covered too, and in any commit message.
#   - absolute home paths /Users/nutoan, /home/skott remaining in the tree
#     or in any historical blob (raw-byte grep, binaries included;
#     scripts/publish.sh exempt for this pattern only).
#   - any tracked file or historical blob larger than 5 MB.
#   - any rattle/, antt/ or x86-model/ path (E01-S01 AC4), any tracked or
#     historical .env.* path (except .env.example), any corpus/**/*.rt|.rs
#     blob whose sha256 matches corpus/originals.lock (E01-S01 AC4 extension).
#
# The public remote is added only inside the temp clone, under the name
# "public"; the local repo's remotes are never touched. Push is a plain
# (non-force) push of main, so a non-fast-forward fails loudly instead of
# rewriting public history. NOTE: changing the filter logic above rewrites
# already-published blobs, so the next push legitimately fails non-FF;
# that one case is republished deliberately with --force-with-lease from a
# --keep clone after eyeballing the diff (never a blind force push).
set -euo pipefail

MODE=dry
KEEP_ON_SUCCESS=0
SRC=""
for arg in "$@"; do
  case "$arg" in
    --push) MODE=push ;;
    --dry-run) MODE=dry ;;
    --keep) KEEP_ON_SUCCESS=1 ;;
    -*) echo "publish: unknown flag: $arg" >&2; exit 2 ;;
    *) [ -z "$SRC" ] || { echo "publish: multiple sources given" >&2; exit 2; }; SRC="$arg" ;;
  esac
done
if [ -z "$SRC" ]; then
  SRC="$(cd "$(dirname "$0")/.." && pwd)"
fi
SRC="$(cd "$SRC" && pwd)"
git -C "$SRC" rev-parse --git-dir >/dev/null 2>&1 || { echo "publish: $SRC is not a git repo" >&2; exit 1; }
git -C "$SRC" branch --show-current >/dev/null 2>&1
command -v git-filter-repo >/dev/null || { echo "publish: git-filter-repo not found" >&2; exit 1; }
command -v python3 >/dev/null || { echo "publish: python3 not found" >&2; exit 1; }

echo "[publish] source: $SRC ($(git -C "$SRC" rev-parse --short HEAD), committed state only)"
DIRTY="$(git -C "$SRC" status --porcelain | wc -l | tr -d ' ')"
[ "$DIRTY" = 0 ] || echo "[publish] NOTE: source has $DIRTY uncommitted change(s); they are NOT published"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/skott-publish.XXXXXX")"
KEEP=0
cleanup() { [ "$KEEP" = 0 ] && [ "$KEEP_ON_SUCCESS" = 0 ] && rm -rf "$TMP"; true; }
trap cleanup EXIT
echo "[publish] work dir: $TMP/repo"

# Fresh clone (--no-local: filter-repo refuses non-fresh clones, and a copied
# clone would still share objects with the source).
git clone --no-local --quiet "$SRC" "$TMP/repo"
cd "$TMP/repo"
git checkout --quiet main

# --- filter callbacks -------------------------------------------------------
MSG_CB="$(cat <<'PYEOF'
import re
_MAP = {
    b"cap-review": b"design review", b"ironman": b"builder",
    b"spiderman": b"builder", b"wanda": b"designer", b"thor": b"builder",
    b"hawkeye": b"reviewer", b"heimdall": b"builder",
    b"blackwidow": b"builder", b"avengers": b"team", b"iftech": b"internal",
}
_PAT = re.compile(rb"\b(cap-review|ironman|spiderman|wanda|thor|hawkeye|heimdall|blackwidow|avengers|iftech)\b", re.I)
def _repl(m):
    t = m.group(0)
    r = _MAP[t.lower()]
    if t.isupper():
        return r.upper()
    if t[:1].isupper():
        return r[:1].upper() + r[1:]
    return r
return _PAT.sub(_repl, message)
PYEOF
)"

FILE_CB="$(cat <<'PYEOF'
import re
_MAP = {
    b"cap-review": b"design review", b"ironman": b"builder",
    b"spiderman": b"builder", b"wanda": b"designer", b"thor": b"builder",
    b"hawkeye": b"reviewer", b"heimdall": b"builder",
    b"blackwidow": b"builder", b"avengers": b"team", b"iftech": b"internal",
}
_PAT = re.compile(rb"\b(cap-review|ironman|spiderman|wanda|thor|hawkeye|heimdall|blackwidow|avengers|iftech)\b", re.I)
def _repl(m):
    t = m.group(0)
    r = _MAP[t.lower()]
    if t.isupper():
        return r.upper()
    if t[:1].isupper():
        return r[:1].upper() + r[1:]
    return r
if filename == b"scripts/publish.sh":
    return (filename, mode, blob_id)
data = value.get_contents_by_identifier(blob_id)
if value.is_binary(data):
    return (filename, mode, blob_id)
new = data.replace(b"/Users/nutoan", b"~").replace(b"/home/skott", b"~skott")
if not filename.startswith(b"corpus/programs/"):
    new = _PAT.sub(_repl, new)
if new != data:
    return (filename, mode, value.insert_file_with_contents(new))
return (filename, mode, blob_id)
PYEOF
)"
# --- run the filter ---------------------------------------------------------
echo "[publish] filtering history (cut internal paths, neutralize messages/tree)..."
git filter-repo --force --quiet \
  --invert-paths \
  --path .iftech/ \
  --path .playwright-cli/ \
  --path .playwright-mcp/ \
  --path .skott/ \
  --path .cache/ \
  --path .metadata_never_index \
  --path CLAUDE.md \
  --path jeeves/train/data/pairs.jsonl \
  --path-glob 'glob:**/__pycache__/**' \
  --prune-empty always \
  --replace-refs delete-no-add \
  --message-callback "$MSG_CB" \
  --file-info-callback "$FILE_CB"
git checkout --quiet main
echo "[publish] filtered HEAD: $(git rev-parse HEAD)"

# --- fail-closed scan -------------------------------------------------------
echo "[publish] scanning filtered tree, every reachable blob in filtered history, and all commit messages..."
if ! python3 <<'PYEOF'
import hashlib, os, re, subprocess, sys

def sh(*a):
    return subprocess.run(a, capture_output=True, check=True).stdout

failures = []
def fail(msg):
    failures.append(msg)

files = sh("git", "ls-files", "-z").decode().split("\0")
files = [f for f in files if f]

# E01-S01 AC4 extension: lock hashes of upstream originals.
lock_hashes = set()
if os.path.exists("corpus/originals.lock"):
    with open("corpus/originals.lock") as fh:
        for line in fh:
            m = re.match(r"^([0-9a-f]{64})\t", line)
            if m:
                lock_hashes.add(m.group(1))

PERSONA = re.compile(rb"\b(cap-review|ironman|spiderman|wanda|thor|hawkeye|heimdall|blackwidow|avengers|iftech)\b", re.I)
SECRET_PATS = [
    ("private-key block", re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("gh token", re.compile(rb"\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b")),
    ("github_pat token", re.compile(rb"\bgithub_pat_[A-Za-z0-9_]{22,}\b")),
    ("AKIA key", re.compile(rb"\bAKIA[0-9A-Z]{16}\b")),
    ("slack token", re.compile(rb"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    ("sk- key", re.compile(rb"\bsk-(proj-)?[A-Za-z0-9]{32,}\b")),
    ("key=value secret", re.compile(rb"(?i)\b(api[_-]?key|access[_-]?token|client[_-]?secret)\b\s*[:=]\s*[\"']?[A-Za-z0-9_\-]{16,}")),
]
# Synthetic detector fixtures live only in the detector's own test file,
# and only the exact known fixture string is exempt (match-scoped: any
# other AKIA-shaped value in that file still fails).
AKIA_EXEMPT_FILE = "packages/cli/test/cli-surface.test.ts"
AKIA_FIXTURE = b"AKIA" b"IOSFODNN7EXAMPLE"  # split: no literal shape in this file
HOME_PATS = [re.compile(rb"/Users/nutoan"), re.compile(rb"/home/skott")]
MAX_BYTES = 5 * 1024 * 1024

def persona_home_exempt_path(p):
    # publish.sh contains the hunted patterns as literals (see header);
    # corpus/programs/** is upstream-derived test data, byte-exact.
    return p == "scripts/publish.sh" or p.startswith("corpus/programs/")

def env_flagged(p):
    base = os.path.basename(p)
    return (base == ".env" or base.startswith(".env.")) and base != ".env.example"

def scan_text(label, data, check_persona, check_home=False, akia_exempt=False):
    for name, pat in SECRET_PATS:
        for m in pat.finditer(data):
            if name == "AKIA key" and akia_exempt and m.group(0) == AKIA_FIXTURE:
                continue
            fail(f"{label}: {name} shape at byte {m.start()}")
    if check_persona:
        m = PERSONA.search(data)
        if m:
            fail(f"{label}: persona word {m.group(0).decode(errors='replace')!r}")
    if check_home:
        for pat in HOME_PATS:
            if pat.search(data):
                fail(f"{label}: absolute home path remains")
                break

# HEAD-tree path checks (label-accurate per path). Content checks for
# HEAD files happen in the history-blob scan below, which covers every
# reachable blob incl. HEAD's, with the same patterns and exemptions.
for f in files:
    if f.split("/")[0] in ("rattle", "antt", "x86-model"):
        fail(f"tree: forbidden upstream path {f}")
    if env_flagged(f):
        fail(f"tree: tracked .env.* file {f}")

# Every reachable blob of the FILTERED history. `git rev-list --objects
# --all` annotates each object with a path (empty for some); content is
# streamed via `git cat-file --batch`. Persona/home are raw-byte greps, so
# binary blobs are covered too. A blob with no known path gets no
# exemption (fail closed); a multi-path blob is exempt only if every
# path is exempt.
blob_paths = {}
for line in sh("git", "rev-list", "--objects", "--all").decode(errors="replace").splitlines():
    parts = line.split(" ", 1)
    oid = parts[0]
    path = parts[1] if len(parts) > 1 else ""
    blob_paths.setdefault(oid, set())
    if path:
        blob_paths[oid].add(path)

blobs_scanned = 0
proc = subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
for oid, paths in blob_paths.items():
    proc.stdin.write((oid + "\n").encode())
    proc.stdin.flush()
    header = proc.stdout.readline().decode(errors="replace").split()
    if len(header) < 3 or header[1] == "missing":
        fail(f"blob {oid}: cat-file missing")
        continue
    _got_oid, otype, size_s = header[0], header[1], header[2]
    size = int(size_s)
    data = proc.stdout.read(size)
    proc.stdout.read(1)  # trailing LF after each batch object
    if otype != "blob":
        continue
    blobs_scanned += 1
    paths = sorted(paths)
    label = paths[0] if paths else f"blob {oid}"
    for p in paths:
        if p.split("/")[0] in ("rattle", "antt", "x86-model"):
            fail(f"history: forbidden upstream path {p} (blob {oid})")
        if env_flagged(p):
            fail(f"history: tracked .env.* path {p} (blob {oid})")
    if size > MAX_BYTES:
        fail(f"{label}: blob larger than 5 MB ({size} bytes, blob {oid})")
    if any(p.startswith("corpus/") and p.endswith((".rt", ".rs")) for p in paths) \
            and hashlib.sha256(data).hexdigest() in lock_hashes:
        fail(f"{label}: corpus blob matches an upstream originals.lock hash (blob {oid})")
    exempt = bool(paths) and all(persona_home_exempt_path(p) for p in paths)
    scan_text(label, data, check_persona=not exempt, check_home=not exempt,
              akia_exempt=AKIA_EXEMPT_FILE in paths)
proc.stdin.close()
proc.wait()

messages = sh("git", "log", "--all", "--format=%B").decode(errors="replace")
scan_text("commit messages", messages.encode(), check_persona=True)
names = sh("git", "log", "--all", "--format=%an <%ae>").decode(errors="replace")
scan_text("commit authors", names.encode(), check_persona=True)

if failures:
    print(f"[publish-scan] FAIL: {len(failures)} hit(s) over {blobs_scanned} history blobs scanned, {len(files)} HEAD files:", file=sys.stderr)
    for x in failures[:50]:
        print(f"  - {x}", file=sys.stderr)
    if len(failures) > 50:
        print(f"  ... and {len(failures) - 50} more", file=sys.stderr)
    sys.exit(1)
print(f"[publish-scan] clean: {len(files)} HEAD files, {blobs_scanned} history blobs scanned, 0 hits")
PYEOF
then
  KEEP=1
  echo "[publish] scan FAILED — filtered clone kept at $TMP/repo for inspection" >&2
  echo "[publish] nothing was pushed" >&2
  exit 1
fi

# --- report / push ----------------------------------------------------------
HEAD_SHA="$(git rev-parse HEAD)"
COMMITS="$(git rev-list --count HEAD)"
if [ "$MODE" = push ]; then
  git remote add public https://github.com/skott-lang/skott-lang.git
  echo "[publish] pushing main ($COMMITS commits, HEAD $HEAD_SHA) to github.com/skott-lang/skott-lang..."
  git push --quiet public HEAD:main
  echo "[publish] pushed: https://github.com/skott-lang/skott-lang/commit/$HEAD_SHA"
else
  echo "[publish] dry run — scan clean. Would push:"
  echo "[publish]   remote: https://github.com/skott-lang/skott-lang.git (ref main)"
  echo "[publish]   commits: $COMMITS, HEAD: $HEAD_SHA"
  echo "[publish] re-run with --push to publish (the temp clone is deleted unless the scan fails)"
fi

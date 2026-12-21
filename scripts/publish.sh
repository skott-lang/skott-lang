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
#   - /Users/nutoan -> ~ and /home/skott -> ~skott in every NON-BINARY blob.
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
# Fail-closed scan of the filtered tree AND all commit messages, run after
# filtering; ANY hit aborts before push:
#   - secret shapes: PRIVATE KEY blocks, ghp_/gho_/... tokens (36+ chars),
#     github_pat_ (22+), AKIA[0-9A-Z]{16}, xox[baprs]- tokens,
#     sk-/sk-proj- keys (32+), api_key/access_token/client_secret values.
#     Documented non-hits: packages/cli/test/cli-surface.test.ts is the
#     secret-detector's own test; its AKIA-shaped and ghp_-shaped inputs are
#     synthetic fixtures (the ghp_ one is 24 chars, real classic PATs are
#     36, below the length threshold; the AKIA one is exempted for that one
#     file only). Any other file matching these shapes still fails.
#   - persona words (word-boundary, case-insensitive) in tree files outside
#     corpus/programs/**, and in any commit message.
#   - absolute home paths /Users/nutoan, /home/skott remaining in the tree.
#   - any tracked file larger than 5 MB.
#   - any rattle/, antt/ or x86-model/ path (E01-S01 AC4), any tracked .env
#     (except .env.example), any corpus/**/*.rt|.rs file whose sha256 matches
#     corpus/originals.lock (E01-S01 AC4 extension).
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
  --path-glob 'glob:**/__pycache__/**' \
  --prune-empty always \
  --replace-refs delete-no-add \
  --message-callback "$MSG_CB" \
  --file-info-callback "$FILE_CB"
git checkout --quiet main
echo "[publish] filtered HEAD: $(git rev-parse HEAD)"

# --- fail-closed scan -------------------------------------------------------
echo "[publish] scanning filtered tree and all commit messages..."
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
# Synthetic detector fixtures live only in the detector's own test file.
AKIA_EXEMPT_FILE = "packages/cli/test/cli-surface.test.ts"
HOME_PATS = [re.compile(rb"/Users/nutoan"), re.compile(rb"/home/skott")]
MAX_BYTES = 5 * 1024 * 1024

def scan_text(label, data, check_persona):
    for name, pat in SECRET_PATS:
        for m in pat.finditer(data):
            if name == "AKIA key" and label == AKIA_EXEMPT_FILE:
                continue
            fail(f"{label}: {name} shape at byte {m.start()}")
    if check_persona:
        m = PERSONA.search(data)
        if m:
            fail(f"{label}: persona word {m.group(0).decode(errors='replace')!r}")

for f in files:
    if f.split("/")[0] in ("rattle", "antt", "x86-model"):
        fail(f"tree: forbidden upstream path {f}")
    base = os.path.basename(f)
    if base == ".env":
        fail(f"tree: tracked .env file {f}")
    size = os.path.getsize(f)
    if size > MAX_BYTES:
        fail(f"tree: file larger than 5 MB: {f} ({size} bytes)")
    with open(f, "rb") as fh:
        data = fh.read()
    if (f.startswith("corpus/") and f.endswith((".rt", ".rs"))
            and hashlib.sha256(data).hexdigest() in lock_hashes):
        fail(f"tree: corpus file matches an upstream originals.lock hash: {f}")
    is_binary = b"\0" in data[:8192]
    # publish.sh contains the hunted patterns as literals (see header).
    self_file = f == "scripts/publish.sh"
    scan_text(f, data, check_persona=not self_file and not f.startswith("corpus/programs/") and not is_binary)
    if not is_binary and not self_file:
        for pat in HOME_PATS:
            if pat.search(data):
                fail(f"{f}: absolute home path remains")
                break

messages = sh("git", "log", "--all", "--format=%B").decode(errors="replace")
scan_text("commit messages", messages.encode(), check_persona=True)
names = sh("git", "log", "--all", "--format=%an <%ae>").decode(errors="replace")
scan_text("commit authors", names.encode(), check_persona=True)

if failures:
    print("[publish-scan] FAIL:", file=sys.stderr)
    for x in failures[:50]:
        print(f"  - {x}", file=sys.stderr)
    if len(failures) > 50:
        print(f"  ... and {len(failures) - 50} more", file=sys.stderr)
    sys.exit(1)
print(f"[publish-scan] clean: {len(files)} files scanned")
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

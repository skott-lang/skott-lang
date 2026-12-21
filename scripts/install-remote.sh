#!/usr/bin/env bash
# install-remote.sh <user@host|ssh-alias> [--role build|run] — E03-S05 AC8.
# --role (default build) is recorded on the host as host.role in
# ~/.config/skott/config.toml via the installed CLI; `skott doctor`
# is role-aware from it (run hosts: build rows n/a, unsandboxed no).
#
# The Linux SEA (E02-S10) does not exist yet, so this uses the AC8
# fallback: rsync the built tree to ~skott/skott-install on the host,
# `pnpm install --frozen-lockfile` there as the unprivileged skott
# account, and install a wrapper at ~/bin/skott (and ~/.local/bin/skott)
# that exports the toolchain PATH for non-interactive ssh:
#   /data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin (r38:
#   bazel + rustup/cargo; harmless no-ops where absent, e.g. r141).
# Idempotent: a fingerprint of the local dist/package files is compared
# with the marker on the host; an unchanged tree reports "no change"
# and skips rsync+install (version is still re-verified).
# Never root: everything runs as the ssh user (skott).
set -euo pipefail

HOST="${1:?usage: scripts/install-remote.sh <user@host|ssh-alias> [--role build|run]}"
shift
ROLE="build"
while [ $# -gt 0 ]; do
  case "$1" in
    --role)
      [ $# -ge 2 ] || { echo "install-remote: --role needs a value (build|run)" >&2; exit 2; }
      ROLE="$2"; shift 2 ;;
    *)
      echo "install-remote: unknown argument: $1 (usage: scripts/install-remote.sh <user@host|ssh-alias> [--role build|run])" >&2; exit 2 ;;
  esac
done
case "$ROLE" in
  build|run) ;;
  *) echo "install-remote: --role must be build or run, got: $ROLE" >&2; exit 2 ;;
esac
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR)
ssh_host() { ssh "${SSH_OPTS[@]}" -T "$HOST" "$@"; }

echo "install-remote: building locally (pnpm build)…"
pnpm build >/dev/null

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}';
  else shasum -a 256 | awk '{print $1}'; fi
}
FP="$({ find packages -type f \( -path '*/dist/*' -o -name package.json \) -not -path '*/node_modules/*' -print0 | sort -z | xargs -0 cat; cat package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .npmrc scripts/install-remote.sh; } | sha256_of)"
echo "install-remote: fingerprint $FP"

CURRENT="$(ssh_host 'cat ~/skott-install/.installed-sha 2>/dev/null || true' | tr -d '[:space:]' || true)"
if [ "$CURRENT" = "$FP" ]; then
  echo "install-remote: no change — fingerprint $FP already installed on $HOST"
else
  echo "install-remote: syncing built tree to $HOST:~/skott-install …"
  rsync -a --delete \
    --exclude '.git/' --exclude 'node_modules/' --exclude '.skott/' \
    --exclude 'site/' --exclude '.internal/' --exclude 'dist/*.tsbuildinfo' \
    -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" \
    package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .npmrc packages \
    "$HOST:skott-install/"
  echo "install-remote: pnpm install on $HOST (as skott)…"
  ssh_host 'export PATH="$HOME/.local/bin:/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:/usr/local/bin:/usr/bin:/bin:$PATH"; cd ~/skott-install && (command -v pnpm >/dev/null || corepack pnpm --version >/dev/null 2>&1 || true) && pnpm install --frozen-lockfile'
  # Wrapper: survives non-interactive ssh (PATH lacks ~/bin and the
  # toolchain dirs there), so the client can call $HOME/bin/skott.
  WRAPPER="$(mktemp)"
  cat > "$WRAPPER" <<'WRAP'
#!/bin/sh
# skott CLI wrapper (install-remote.sh, E03-S05 AC8): toolchain PATH for
# non-interactive ssh on r38 (bazel/rustup), then the built CLI.
export PATH="/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
# Remote build-host compiler env (r38 tree; no-ops where absent, e.g. r141).
# The sandbox hides $HOME, so caches/toolchains must live outside it:
# install-remote mirrors the bazelisk cache to /data/skott-run/bazelisk-cache.
if [ -z "${SKOTT_COMPILER_TREE:-}" ] && [ -d /data/skott-run/e02s07/tree/rattle ]; then export SKOTT_COMPILER_TREE=/data/skott-run/e02s07/tree/rattle; fi
if [ -d /data/skott-run/bazelisk-cache ]; then
  export BAZELISK_HOME=${BAZELISK_HOME:-/data/skott-run/bazelisk-cache}
  if [ -z "${SKOTT_BAZEL:-}" ]; then
    _real_bazel="$(find /data/skott-run/bazelisk-cache/downloads -name bazel -path '*/bin/bazel' -type f 2>/dev/null | head -1)"
    [ -n "$_real_bazel" ] && export SKOTT_BAZEL="$_real_bazel"
  fi
fi
if [ -d /data/skott/toolchain/rustup ]; then export RUSTUP_HOME=${RUSTUP_HOME:-/data/skott/toolchain/rustup}; export CARGO_HOME=${CARGO_HOME:-/data/skott/toolchain/cargo}; fi
if [ -z "${SKOTT_OUTPUT_USER_ROOT:-}" ]; then
  if [ -d /data/skott-run/skott-gate/bazel-root ]; then export SKOTT_OUTPUT_USER_ROOT=/data/skott-run/skott-gate/bazel-root;
  else export SKOTT_OUTPUT_USER_ROOT=/data/skott-run/bazel-root; fi
fi
exec node "$HOME/skott-install/packages/cli/dist/index.js" "$@"
WRAP
  ssh_host 'mkdir -p ~/bin ~/.local/bin'
  rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" "$WRAPPER" "$HOST:bin/skott"
  rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" "$WRAPPER" "$HOST:.local/bin/skott"
  # Second tree copy OUTSIDE $HOME (/data/skott-run/skott-cli): the
  # remote sandbox hides $HOME (tmpfs), so a nested remote `check`
  # cannot exec ~/bin/skott or ~/skott-install — it runs this copy.
  if ssh_host '[ -d /data/skott-run ] && [ -w /data/skott-run ]'; then
    rsync -a --delete \
      --exclude '.git/' --exclude 'node_modules/' --exclude '.skott/' \
      --exclude 'site/' --exclude '.internal/' \
      -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" \
      package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .npmrc packages \
      "$HOST:/data/skott-run/skott-cli/" || echo "install-remote: WARNING /data/skott-run/skott-cli sync failed (nested remote check will fall back to PATH skott)"
    ssh_host 'export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"; cd /data/skott-run/skott-cli && pnpm install --frozen-lockfile >/dev/null 2>&1 || pnpm install --frozen-lockfile' || echo "install-remote: WARNING skott-cli pnpm install failed"
  fi
  # Mirror the bazelisk download cache outside $HOME for the sandbox
  # (137M on r38; no-op where bazelisk never ran, e.g. r141).
  ssh_host '[ -d ~/.cache/bazelisk/downloads ] && mkdir -p /data/skott-run/bazelisk-cache && rsync -a ~/.cache/bazelisk/downloads/ /data/skott-run/bazelisk-cache/downloads/ || true'
  ssh_host "chmod +x ~/bin/skott ~/.local/bin/skott && printf %s '$FP' > ~/skott-install/.installed-sha"
  rm -f "$WRAPPER"
  echo "install-remote: installed on $HOST"
fi

# Record the host role on BOTH paths (install and no-change): a
# re-run with a new --role must take effect without a reinstall.
# Uses the installed CLI's direct config surface (no TTY gate).
echo "install-remote: setting host.role=$ROLE on $HOST …"
ssh_host "\$HOME/bin/skott config set host.role $ROLE"

echo "install-remote: verifying as skott (\$HOME/bin/skott version --json)…"
ssh_host '$HOME/bin/skott version --json'
echo "install-remote: ok"

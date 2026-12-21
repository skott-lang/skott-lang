import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The installer fingerprints packages/*/dist + package.json files. In the
// real repo, sibling package tests running in parallel (pnpm -r) rewrite
// dist files between the two runs, so the fingerprint drifts and the
// idempotent branch flakes. Run the real script from a frozen fixture
// tree that holds exactly the installer's local inputs instead.
function fixtureRepo(): string {
  const repoRoot = join(import.meta.dirname, "..", "..", "..");
  const root = mkdtempSync(join(tmpdir(), "skott-installer-repo-"));
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "packages", "cli", "dist"), { recursive: true });
  for (const f of [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
    ".npmrc",
  ]) {
    copyFileSync(join(repoRoot, f), join(root, f));
  }
  copyFileSync(
    join(repoRoot, "scripts", "install-remote.sh"),
    join(root, "scripts", "install-remote.sh"),
  );
  writeFileSync(
    join(root, "packages", "cli", "package.json"),
    '{"name":"@skott-lang/cli","version":"0.1.0"}\n',
  );
  writeFileSync(join(root, "packages", "cli", "dist", "index.js"), "// fixture\n");
  return root;
}

// AC8 installer branch coverage with fake ssh/rsync/pnpm on PATH:
// first run installs + writes the fingerprint marker; second run with
// the same fingerprint must report "no change" and skip the tree sync.
test("install-remote.sh: idempotent — second run reports no change and skips rsync (AC8)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-installer-"));
  const bin = join(dir, "bin");
  const log = join(dir, "calls.log");
  const state = join(dir, "marker");
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, "");
  const fake = (name: string, body: string) => {
    const p = join(bin, name);
    writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(p, 0o755);
  };
  fake(
    "ssh",
    [
      `echo "ssh $*" >> "$FAKE_LOG"`,
      `case "$*" in`,
      `  *printf*".installed-sha"*) fp=$(printf %s "$*" | sed -n "s/.*printf %s '\\([0-9a-f]*\\)'.*/\\1/p"); printf %s "$fp" > "$FAKE_STATE";;`,
      `  *".installed-sha"*) cat "$FAKE_STATE" 2>/dev/null || true;;`,
      `  *"version --json"*) echo '{"version":"0.1.0","schemaVersion":1}';;`,
      `  *) : ;;`,
      `esac`,
      `exit 0`,
    ].join("\n"),
  );
  fake("rsync", `echo "rsync $*" >> "$FAKE_LOG"\nexit 0`);
  fake("pnpm", `echo "pnpm $*" >> "$FAKE_LOG"\nexit 0`);
  const repoRoot = fixtureRepo();
  const script = join(repoRoot, "scripts", "install-remote.sh");
  const run = () =>
    spawnSync("bash", [script, "skott@fakehost"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 120_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        FAKE_LOG: log,
        FAKE_STATE: state,
      },
    });
  const first = run();
  assert.equal(first.status, 0, `first install failed:\n${first.stdout}\n${first.stderr}`);
  assert.match(first.stdout, /installed on skott@fakehost/);
  const afterFirst = readFileSync(log, "utf8");
  assert.match(afterFirst, /rsync /, "first run syncs the tree");
  assert.match(readFileSync(state, "utf8"), /^[0-9a-f]{64}$/, "fingerprint marker written");
  const second = run();
  assert.equal(second.status, 0, `second install failed:\n${second.stdout}\n${second.stderr}`);
  assert.match(second.stdout, /no change/);
  const afterSecond = readFileSync(log, "utf8").slice(afterFirst.length);
  assert.doesNotMatch(afterSecond, /rsync /, "second run skips the tree sync (idempotent branch)");
  assert.match(
    second.stdout,
    /"version":"0\.1\.0"/,
    "version still verified on the no-change path",
  );
});

test("install-remote.sh --role: sets host.role on install AND no-change paths; bogus role refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-installer-role-"));
  const bin = join(dir, "bin");
  const log = join(dir, "calls.log");
  const state = join(dir, "marker");
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, "");
  const fake = (name: string, body: string) => {
    const p = join(bin, name);
    writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(p, 0o755);
  };
  fake(
    "ssh",
    [
      `echo "ssh $*" >> "$FAKE_LOG"`,
      `case "$*" in`,
      `  *printf*".installed-sha"*) fp=$(printf %s "$*" | sed -n "s/.*printf %s '\\([0-9a-f]*\\)'.*/\\1/p"); printf %s "$fp" > "$FAKE_STATE";;`,
      `  *".installed-sha"*) cat "$FAKE_STATE" 2>/dev/null || true;;`,
      `  *"version --json"*) echo '{"version":"0.1.0","schemaVersion":1}';;`,
      `  *) : ;;`,
      `esac`,
      `exit 0`,
    ].join("\n"),
  );
  fake("rsync", `echo "rsync $*" >> "$FAKE_LOG"\nexit 0`);
  fake("pnpm", `echo "pnpm $*" >> "$FAKE_LOG"\nexit 0`);
  const repoRoot = fixtureRepo();
  const script = join(repoRoot, "scripts", "install-remote.sh");
  const run = (args: string[]) =>
    spawnSync("bash", [script, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 120_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        FAKE_LOG: log,
        FAKE_STATE: state,
      },
    });
  const bad = run(["skott@fakehost", "--role", "bogus"]);
  assert.notEqual(bad.status, 0, "bogus role must be refused");
  const first = run(["skott@fakehost", "--role", "run"]);
  assert.equal(first.status, 0, `install failed:\n${first.stdout}\n${first.stderr}`);
  assert.match(
    readFileSync(log, "utf8"),
    /config set host\.role run/,
    "role applied on install path",
  );
  const afterFirst = readFileSync(log, "utf8");
  const second = run(["skott@fakehost", "--role", "run"]);
  assert.equal(second.status, 0, `no-change run failed:\n${second.stdout}\n${second.stderr}`);
  assert.match(second.stdout, /no change/);
  const afterSecond = readFileSync(log, "utf8").slice(afterFirst.length);
  assert.match(afterSecond, /config set host\.role run/, "role applied even on the no-change path");
});

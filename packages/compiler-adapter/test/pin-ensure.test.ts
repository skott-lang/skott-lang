import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  EnsureError,
  canonicalManifestText,
  computeCanonicalManifestHash,
  ensureCompiler,
  FIRST_BUILD_MESSAGE,
} from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), "skott-tree-"));
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, ".git", "objects"), { recursive: true });
  writeFileSync(join(root, ".git", "objects", "junk"), "must be excluded");
  writeFileSync(join(root, "src", "b.txt"), "bee\n");
  writeFileSync(join(root, "src", "a.txt"), "aye\n");
  writeFileSync(join(root, "tool.sh"), "#!/bin/sh\ntrue\n");
  chmodSync(join(root, "tool.sh"), 0o755);
  writeFileSync(join(root, "src", "target.txt"), "target bytes\n");
  symlinkSync("target.txt", join(root, "src", "link.txt"));
  return root;
}

test("canonical manifest: byte-order lines, normalised modes, symlink as target, .git excluded (AC1 match)", async () => {
  const root = makeTree();
  const text = await canonicalManifestText(root);
  const lines = text.trim().split("\n");
  assert.equal(lines.length, 5, text); // a.txt, b.txt, link.txt, target.txt, tool.sh
  assert.match(lines[0] ?? "", /^100644 [0-9a-f]{64} src\/a\.txt$/);
  assert.match(lines[1] ?? "", /^100644 [0-9a-f]{64} src\/b\.txt$/);
  // Symlink recorded as its target file's bytes and mode.
  const linkLine = lines.find((l) => l.endsWith("src/link.txt")) ?? "";
  const targetLine = lines.find((l) => l.endsWith("src/target.txt")) ?? "";
  assert.equal(linkLine.split(" ")[1], targetLine.split(" ")[1]);
  assert.match(lines.find((l) => l.endsWith("tool.sh")) ?? "", /^100755 /);
  assert.ok(!text.includes(".git/"));
  const h1 = await computeCanonicalManifestHash(root);
  const h2 = await computeCanonicalManifestHash(root);
  assert.equal(h1, h2);
  assert.match(h1, /^[0-9a-f]{64}$/);
  // Mode normalisation: 755 vs 700 both normalise to 100755 -> same hash.
  chmodSync(join(root, "tool.sh"), 0o700);
  assert.equal(await computeCanonicalManifestHash(root), h1);
});

test("ensureCompiler: matching hash proceeds; second run reports cache hit (AC1 match, AC3)", async () => {
  const root = makeTree();
  // An already-built tree: the seed binary the cache copies read-only.
  // Written before hashing so the pin covers the tree as-is.
  mkdirSync(join(root, "rattle", "build"), { recursive: true });
  writeFileSync(join(root, "rattle", "build", "rattle"), "fake built compiler\n");
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const sha = await computeCanonicalManifestHash(root);
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha };
  const logs: string[] = [];
  const first = await ensureCompiler(pin, {
    treeDir: root,
    homeDir: home,
    yes: true,
    log: (l) => logs.push(l),
  });
  assert.equal(first.cacheHit, false);
  const second = await ensureCompiler(pin, {
    treeDir: root,
    homeDir: home,
    log: (l) => logs.push(l),
  });
  assert.equal(second.cacheHit, true, "second run must be a cache hit without --yes");
  assert.ok(
    logs.some((l) => l.startsWith("cache hit:")),
    logs.join(" | "),
  );
});

test("ensureCompiler: hash mismatch refuses with exit 2 and builds nothing (AC1 mismatch)", async () => {
  const root = makeTree();
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: "0".repeat(64) };
  await assert.rejects(
    ensureCompiler(pin, { treeDir: root, homeDir: home, yes: true, log: () => {} }),
    (error: unknown) => {
      assert.ok(error instanceof EnsureError);
      assert.equal(error.exitCode, 2);
      assert.match(error.message, /pin mismatch/);
      return true;
    },
  );
});

test("ensureCompiler: a branch name rev is rejected by the schema with exit 2 (AC1 branch)", async () => {
  const pin = { repo: "https://github.com/anthropics/rattle", rev: "main", sha256: "0".repeat(64) };
  await assert.rejects(ensureCompiler(pin, { yes: true, log: () => {} }), (error: unknown) => {
    assert.ok(error instanceof EnsureError);
    assert.equal(error.exitCode, 2);
    assert.match(error.message, /40-hex/);
    return true;
  });
});

test("ensureCompiler: first build without --yes prints the cost message and exits 3 (AC3)", async () => {
  const root = makeTree();
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const sha = await computeCanonicalManifestHash(root);
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha };
  const logs: string[] = [];
  await assert.rejects(
    ensureCompiler(pin, { treeDir: root, homeDir: home, log: (l) => logs.push(l) }),
    (error: unknown) => {
      assert.ok(error instanceof EnsureError);
      assert.equal(error.exitCode, 3);
      assert.match(error.message, /first build: 4-6 h, 32 GiB/);
      return true;
    },
  );
  assert.ok(logs.includes(FIRST_BUILD_MESSAGE), logs.join(" | "));
});

test("manifest/ensure: a tree that cannot be read rejects fail-closed (no partial hash, exit 2)", async () => {
  const missing = join(tmpdir(), "skott-no-such-tree-xyz");
  await assert.rejects(computeCanonicalManifestHash(missing));
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: "2".repeat(64) };
  await assert.rejects(
    ensureCompiler(pin, {
      treeDir: missing,
      homeDir: mkdtempSync(join(tmpdir(), "skott-home-")),
      yes: true,
      log: () => {},
    }),
    (error: unknown) => {
      assert.ok(error instanceof EnsureError);
      assert.equal(error.exitCode, 2);
      return true;
    },
  );
});

test("ensureCompiler: --yes with a build seam builds once, then cache-hits (AC3 resumed builds)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: "1".repeat(64) };
  let builds = 0;
  const opts = {
    homeDir: home,
    yes: true,
    log: () => {},
    buildCompiler: async (cacheDir: string) => {
      builds++;
      writeFileSync(join(cacheDir, "rattle"), "fake built compiler\n");
    },
  };
  const first = await ensureCompiler(pin, opts);
  assert.equal(first.cacheHit, false);
  const second = await ensureCompiler(pin, { ...opts, yes: false });
  assert.equal(second.cacheHit, true);
  assert.equal(builds, 1);
});

test("ensureCompiler: --yes on a tree with no built binary writes NO marker and exits 3 (fail-open cache regression)", async () => {
  const root = makeTree(); // clean checkout: no rattle/build/rattle
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const sha = await computeCanonicalManifestHash(root);
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha };
  await assert.rejects(
    ensureCompiler(pin, { treeDir: root, homeDir: home, yes: true, log: () => {} }),
    (error: unknown) => {
      assert.ok(error instanceof EnsureError);
      assert.equal(error.exitCode, 3);
      assert.match(error.message, /no compiler binary produced/);
      return true;
    },
  );
  const { existsSync } = await import("node:fs");
  assert.equal(
    existsSync(join(home, ".cache", "skott", "compilers", sha, "marker.json")),
    false,
    "no marker may certify a missing binary",
  );
});

test("ensureCompiler: a build seam that produces no binary writes NO marker and exits 3", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const sha = "3".repeat(64);
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha };
  await assert.rejects(
    ensureCompiler(pin, { homeDir: home, yes: true, log: () => {}, buildCompiler: async () => {} }),
    (error: unknown) => {
      assert.ok(error instanceof EnsureError);
      assert.equal(error.exitCode, 3);
      return true;
    },
  );
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(join(home, ".cache", "skott", "compilers", sha, "marker.json")), false);
});

test("ensureCompiler: a marker whose binary vanished is a cache MISS, never a hit", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  const sha = "4".repeat(64);
  const cacheDir = join(home, ".cache", "skott", "compilers", sha);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(
    join(cacheDir, "marker.json"),
    `${JSON.stringify({ rev: REV, sha256: sha, binary: join(cacheDir, "rattle") })}\n`,
  );
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha };
  // No --yes: a true hit would return; a miss must demand confirmation exit 3.
  await assert.rejects(ensureCompiler(pin, { homeDir: home, log: () => {} }), (error: unknown) => {
    assert.ok(error instanceof EnsureError);
    assert.equal(error.exitCode, 3);
    assert.match(error.message, /first build/);
    return true;
  });
});

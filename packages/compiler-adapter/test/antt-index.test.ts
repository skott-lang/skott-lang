import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  anttIndexCacheDir,
  anttIndexKey,
  buildBm25Index,
  ensureAnttIndex,
  extractAnttRecords,
  findAnttFiles,
  stemToken,
  tokenizeForBm25,
  type AnttSourceFile,
} from "../src/antt-index.ts";

const HERE = join(fileURLToPath(new URL(".", import.meta.url)));
const FIXTURE_ROOT = join(HERE, "fixtures", "antt");

function fixtureFiles(): AnttSourceFile[] {
  return findAnttFiles(FIXTURE_ROOT).map((full) => {
    const rel = full
      .slice(FIXTURE_ROOT.length + 1)
      .split("\\")
      .join("/");
    return {
      file: rel,
      library: rel.startsWith("std/") ? "std" : "native",
      text: readFileSync(full, "utf8"),
    };
  });
}

test("AC7 extractor: 3 authored fixtures yield declarations, skip data/record blocks and where-helpers", () => {
  const files = fixtureFiles();
  assert.equal(files.length, 3, "exactly the 3 authored fixture files");
  const records = files.flatMap((f) => extractAnttRecords(f.text, f.file, f.library));
  const names = records.map((r) => r.name);
  for (const expected of [
    "zero-add",
    "add_assoc",
    "add_comm",
    "le_refl",
    "le_trans",
    "mem-map_of_mem",
    "is-shade",
  ]) {
    assert.ok(names.includes(expected), `missing ${expected}`);
  }
  for (const absent of ["pale", "deep", "lo", "hi", "inner-step"]) {
    assert.ok(!names.includes(absent), `${absent} must not be indexed (data/record/where block)`);
  }
  const memAppend = records.find((r) => r.name === "mem-append");
  assert.ok(memAppend !== undefined);
  assert.match(memAppend.statement, /Mem a \(s \+\+ t\)/);
  assert.match(
    memAppend.statement,
    /Mem a s ⊎ Mem a t/,
    "multi-line statement continuation is joined",
  );
  assert.equal(memAppend.library, "std");
  assert.equal(memAppend.file, "std/ListLaws.antt");
});

test("AC7 stemming/tokenization: reversing meets reverse, addition meets add", () => {
  assert.equal(stemToken("reversing"), stemToken("reverse"));
  assert.equal(stemToken("appended"), "append");
  assert.equal(stemToken("addition"), "add");
  assert.ok(tokenizeForBm25("length-append").includes("length"));
  assert.ok(tokenizeForBm25("memMap_ofMem").includes("mem"));
});

test("AC1: 10 authored (query, expected) pairs — expected in top 10 for >=8", () => {
  const index = buildBm25Index(fixtureFiles());
  // Every expected lemma below exists in the pinned AnTT library
  // (rattle/antt/lib at rev 3237c149…; verified against that tree).
  const pairs: readonly (readonly [string, string])[] = [
    ["add comm swap operands n m", "add_comm"],
    ["add assoc regrouping n m k", "add_assoc"],
    ["zero add plus n equals n", "zero-add"],
    ["le refl every n", "le_refl"],
    ["le trans chain n m k", "le_trans"],
    ["length of appended lists sum", "length-append"],
    ["reversing a list keeps its length", "length-reverse"],
    ["mapping a function over list keeps length", "length-map"],
    ["mem in appended list left right", "mem-append"],
    ["mem preserved mapping function over list", "mem-map_of_mem"],
  ];
  let hits = 0;
  for (const [query, expected] of pairs) {
    const results = index.search(query, 10);
    assert.ok(results.length <= 10);
    if (results.some((h) => h.record.name === expected)) hits++;
  }
  assert.ok(hits >= 8, `only ${hits}/10 expected lemmas in top 10`);
  assert.equal(hits, 10);
});

test("AC1: limit is honoured and bad limits fail loudly", () => {
  const index = buildBm25Index(fixtureFiles());
  assert.equal(index.search("length list", 1).length, 1);
  assert.equal(index.search("length list", 2).length, 2);
  assert.deepEqual(index.search("!!!", 10), []);
  assert.throws(() => index.search("length", 0), RangeError);
  assert.throws(() => index.search("length", 1.5), RangeError);
  assert.equal(index.exists("add_comm"), true);
  assert.equal(index.exists("no-such-lemma"), false);
});

test("AC7 cache: keyed by content sha256 under <XDG_CACHE_HOME>/skott/index/<sha256>/, second run is a hit", () => {
  const scratch = mkdtempSync(join(tmpdir(), "skott-antt-index-"));
  try {
    const tree = join(scratch, "tree");
    mkdirSync(join(tree, "native"), { recursive: true });
    writeFileSync(
      join(tree, "native", "A.antt"),
      "pub add_comm : (n m : ℕ) → n + m ≡ m + n\nadd_comm n m = refl\n",
    );
    const cacheHome = join(scratch, "xdg-cache");
    const env = { ...process.env, XDG_CACHE_HOME: cacheHome, HOME: join(scratch, "home") };
    const first = ensureAnttIndex({ treeRoot: tree, env });
    assert.equal(first.fromCache, false);
    assert.match(first.key, /^[0-9a-f]{64}$/);
    assert.equal(first.cacheDir, join(cacheHome, "skott", "index", first.key));
    assert.equal(anttIndexCacheDir(first.key, { env }), first.cacheDir);
    assert.ok(existsSync(join(first.cacheDir, "records.json")), "records.json written to cache");
    assert.equal(first.index.records.length, 1);
    const second = ensureAnttIndex({ treeRoot: tree, env });
    assert.equal(second.fromCache, true);
    // Wrong-shaped cached records are rebuilt, never trusted.
    writeFileSync(join(second.cacheDir, "records.json"), "[{}]");
    const rebuilt = ensureAnttIndex({ treeRoot: tree, env });
    assert.equal(rebuilt.fromCache, false);
    assert.equal(rebuilt.index.records[0]?.name, "add_comm");
    assert.equal(rebuilt.index.search("add comm", 3).length, 1);
    assert.equal(second.key, first.key);
    // Content change -> new key, fresh build.
    writeFileSync(
      join(tree, "native", "A.antt"),
      "pub le_refl : (n : ℕ) → n ≤ n\nle_refl n = refl\n",
    );
    const third = ensureAnttIndex({ treeRoot: tree, env });
    assert.notEqual(third.key, first.key);
    assert.equal(third.fromCache, false);
    assert.equal(third.index.records[0]?.name, "le_refl");
    // Key is path-sensitive.
    const k1 = anttIndexKey([{ file: "a.antt", text: "x" }]);
    const k2 = anttIndexKey([{ file: "b.antt", text: "x" }]);
    assert.notEqual(k1, k2);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("findAnttFiles: symlinked dirs are skipped (loop cannot recurse)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "skott-antt-walk-"));
  try {
    const tree = join(scratch, "tree");
    mkdirSync(join(tree, "native"), { recursive: true });
    writeFileSync(
      join(tree, "native", "A.antt"),
      "pub add_comm : (n m : \u2115) \u2192 n + m \u2261 m + n\n",
    );
    symlinkSync(join(tree, "native"), join(tree, "native", "loop"));
    symlinkSync(join(tree, "gone"), join(tree, "native", "dangling.antt"));
    const found = findAnttFiles(tree);
    assert.equal(found.length, 1);
    assert.ok(found[0]?.endsWith(join("native", "A.antt")));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("AC7: no AnTT tree file is committed — fixtures are the only .antt sources here", () => {
  const files = fixtureFiles();
  for (const f of files) {
    assert.ok(!f.file.includes("rattle"), `fixture path must not look like a tree copy: ${f.file}`);
    assert.ok(f.text.length < 4000, "fixture stays small and authored");
  }
});

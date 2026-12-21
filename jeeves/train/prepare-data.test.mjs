#!/usr/bin/env node
/**
 * Tests for prepare-data.mjs helpers + CLI check mode (E04-S06 r2):
 * determinism (two extractor runs byte-identical), manifest
 * build/check, held-out split guard, and the --check reject branch.
 * Run: node jeeves/train/prepare-data.test.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNoHeldOut, buildManifest, checkManifest, heldOutCrate, sha256Of } from "./prepare-data.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PREP = join(HERE, "prepare-data.mjs");
let allOk = true;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${cond ? "" : ` — ${detail}`}`);
  allOk &&= cond;
};

check("heldOutCrate tests/programs", heldOutCrate("tests/programs/cat/proofs/Lib.antt") === "tests/programs/cat");
check("heldOutCrate examples", heldOutCrate("examples/zlib/Main.antt") === "examples/zlib");
check("heldOutCrate training pool is null", heldOutCrate("library/foo/Lib.antt") === null);
check(
  "split guard flags held-out leak",
  assertNoHeldOut([{ file: "tests/programs/cat/Lib.antt" }], ["tests/programs/cat"]).length === 1,
);
check(
  "split guard passes training pool",
  assertNoHeldOut([{ file: "library/foo/Lib.antt" }], ["tests/programs/cat"]).length === 0,
);

const dir = mkdtempSync(join(tmpdir(), "skott-prep-"));
try {
  const proof = join(dir, "tree", "library", "demo", "proofs", "Lib.antt");
  mkdirSync(dirname(proof), { recursive: true });
  writeFileSync(proof, [
    "-- SPDX-License-Identifier: Apache-2.0",
    "from std.List use append-nil",
    "pub my-lemma : (xs : List Nat) -> xs = xs",
    "my-lemma xs = grind (append-nil)",
    "",
  ].join("\n"));
  const outDir = join(dir, "out");
  const rev = "a".repeat(40);
  const r = spawnSync(process.execPath, [PREP, "--root", join(dir, "tree"), "--out-dir", outDir, "--rev", rev, "--runs", "2"], { encoding: "utf8" });
  check("regenerate exits 0", r.status === 0, `${r.stdout}\n${r.stderr}`);
  check("regenerate reports byte-identical runs", /byte-identical/.test(r.stdout), r.stdout);
  const pairsText = readFileSync(join(outDir, "pairs.jsonl"), "utf8");
  const manifest = JSON.parse(readFileSync(join(outDir, "pairs.manifest.json"), "utf8"));
  check("manifest rev recorded", manifest.compilerRev === rev);
  check("manifest sha matches pairs", manifest.pairsSha256 === sha256Of(pairsText));
  check("manifest pair count", manifest.pairCount === 1, String(manifest.pairCount));
  check("LICENSES.csv lists source with sha256", /^path,licence,sha256\nlibrary\/demo\/proofs\/Lib\.antt,Apache-2.0,[0-9a-f]{64}\n/.test(readFileSync(join(outDir, "LICENSES.csv"), "utf8")));
  check("checkManifest clean", checkManifest({ pairsText, manifest }).length === 0);
  check("checkManifest rejects tampered pairs", checkManifest({ pairsText: pairsText + "{}\n", manifest }).length > 0);
  const built = buildManifest({ rev, extractorCommand: "x", pairCount: 1, pairsSha256: "b".repeat(64), heldOutCrates: ["examples/zlib", "examples/zlib"], licenceCleanCount: 1, droppedNullGoalCount: 7 });
  check("buildManifest dedupes+sorts held-out", built.heldOutCrates.length === 1);
  check("buildManifest records dropped null-goal count", built.pairsDroppedNullGoal === 7, JSON.stringify(built.pairsDroppedNullGoal));
  check("regenerated manifest carries pairsDroppedNullGoal", manifest.pairsDroppedNullGoal === 0, JSON.stringify(manifest.pairsDroppedNullGoal));

  const bad = spawnSync(process.execPath, [PREP, "--check", "--pairs", join(outDir, "pairs.jsonl"), "--manifest", join(outDir, "pairs.manifest.json")], { encoding: "utf8" });
  check("--check passes on generated data", bad.status === 0, bad.stderr);
  writeFileSync(join(outDir, "pairs.tampered.jsonl"), pairsText.replace("append-nil", "append-nilx"));
  const bad2 = spawnSync(process.execPath, [PREP, "--check", "--pairs", join(outDir, "pairs.tampered.jsonl"), "--manifest", join(outDir, "pairs.manifest.json")], { encoding: "utf8" });
  check("--check rejects tampered pairs (exit 1)", bad2.status === 1, String(bad2.status));
  const noArgs = spawnSync(process.execPath, [PREP], { encoding: "utf8" });
  check("no args fails closed (exit 2)", noArgs.status === 2, String(noArgs.status));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(allOk ? "PASS: prepare-data tests" : "FAIL: prepare-data tests");
process.exitCode = allOk ? 0 : 1;

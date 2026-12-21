#!/usr/bin/env node
/**
 * Tests for train-spk2.py boundary/guard branches (E04-S06 r2).
 * The CUDA training branch is proven on r141 (smoke run); here we
 * pin, anywhere: python syntax, the held-out split guard helpers,
 * argparse/fail-closed branches (no --fp16, empty manifest
 * held-out list, missing files) — each must exit non-zero.
 * Run: node jeeves/train/train-spk2.test.mjs
 * Skips (exit 0, noted) if python3 absent.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT = join(HERE, "train-spk2.py");
const PREDICT = join(HERE, "predict-spk2.py");
let allOk = true;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  allOk &&= ok;
};
const py = (code) => spawnSync("python3", ["-c", code], { encoding: "utf8" });

const syntax = py(`import ast; ast.parse(open(${JSON.stringify(SCRIPT)}).read()); ast.parse(open(${JSON.stringify(PREDICT)}).read())`);
if (syntax.error && syntax.error.code === "ENOENT") {
  console.log("SKIP: python3 not available on this host");
  process.exit(0);
}
check("train-spk2.py + predict-spk2.py parse under python3", syntax.status === 0, syntax.stderr.trim().slice(0, 160));

const guard = py(`
import importlib.util
spec = importlib.util.spec_from_file_location("t", ${JSON.stringify(SCRIPT)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
assert m.held_out_crate("tests/programs/cat/proofs/Lib.antt") == "tests/programs/cat"
assert m.held_out_crate("examples/zlib/Main.antt") == "examples/zlib"
assert m.held_out_crate("library/foo/Lib.antt") is None
kept, dropped = m.filter_train_pairs(
    [{"file": "library/foo/Lib.antt"}, {"file": "tests/programs/cat/Lib.antt"}],
    ["tests/programs/cat"])
assert len(kept) == 1 and dropped == 1, (kept, dropped)
assert m.is_held_out("examples/zlib/a.antt", ["examples/zlib"])
import tempfile, os
boxdir = tempfile.mkdtemp()
assert m.load_or_create_box_start(boxdir, now=1000.0) == 1000.0
assert m.load_or_create_box_start(boxdir, now=999999.0) == 1000.0, "relaunch must not extend the box"
open(os.path.join(boxdir, "box-start.json"), "w").write('{"boxStartEpoch": "soon"}')
try:
    m.load_or_create_box_start(boxdir, now=1.0); raise AssertionError("corrupt box must fail")
except ValueError: pass
try:
    m.verify_pairs_against_manifest(bytes([120,10]), {"pairsSha256": "0"*64, "pairCount": 1}); raise AssertionError("sha mismatch must fail")
except ValueError: pass
try:
    m.verify_pairs_against_manifest(bytes([120,10]), {"pairsSha256": __import__("hashlib").sha256(bytes([120,10])).hexdigest(), "pairCount": 9}); raise AssertionError("count mismatch must fail")
except ValueError: pass
assert m.verify_pairs_against_manifest(bytes([120,10]), {"pairsSha256": __import__("hashlib").sha256(bytes([120,10])).hexdigest(), "pairCount": 1})
prompt, completion = m.format_example({"goal": "pub x : Nat = 1", "tactic": "grind", "lemmas": ["a", "b"]})
assert "Lemmas:" in prompt and completion == " a, b", (prompt, completion)
print("GUARD_OK")
`);
check("split guard + format helpers behave", guard.status === 0 && guard.stdout.includes("GUARD_OK"), guard.stderr.trim().slice(0, 200));

const dir = mkdtempSync(join(tmpdir(), "skott-train-"));
try {
  const manifest = join(dir, "pairs.manifest.json");
  const data = join(dir, "pairs.jsonl");
  const dataText = JSON.stringify({ file: "library/foo/Lib.antt", goal: "g", tactic: "grind", lemmas: ["a"] }) + "\n";
  const dataSha = createHash("sha256").update(dataText).digest("hex");
  writeFileSync(manifest, JSON.stringify({ heldOutCrates: ["tests/programs/cat"], pairsSha256: dataSha, pairCount: 1 }));
  writeFileSync(data, dataText);
  const noFp16 = spawnSync("python3", [SCRIPT, "--data", data, "--manifest", manifest, "--out", join(dir, "ckpt")], { encoding: "utf8" });
  check("missing --fp16 fails closed", noFp16.status !== 0, `exit ${noFp16.status}`);
  const emptyManifest = join(dir, "empty.manifest.json");
  writeFileSync(emptyManifest, JSON.stringify({ heldOutCrates: [] }));
  const emptyHeld = spawnSync("python3", [SCRIPT, "--data", data, "--manifest", emptyManifest, "--out", join(dir, "ckpt"), "--fp16"], { encoding: "utf8" });
  check("empty heldOutCrates fails closed", emptyHeld.status === 2 && /heldOutCrates/.test(emptyHeld.stderr), `exit ${emptyHeld.status} ${emptyHeld.stderr}`);
  const tampered = join(dir, "tampered.jsonl");
  writeFileSync(tampered, dataText.replace('"a"', '"tampered"'));
  const shaBad = spawnSync("python3", [SCRIPT, "--data", tampered, "--manifest", manifest, "--out", join(dir, "ckpt"), "--fp16"], { encoding: "utf8" });
  check("data sha256 mismatch vs manifest exits 2", shaBad.status === 2 && /sha256/.test(shaBad.stderr), `exit ${shaBad.status} ${shaBad.stderr.slice(0, 200)}`);
  const countManifest = join(dir, "count.manifest.json");
  writeFileSync(countManifest, JSON.stringify({ heldOutCrates: ["tests/programs/cat"], pairsSha256: dataSha, pairCount: 99 }));
  const countBad = spawnSync("python3", [SCRIPT, "--data", data, "--manifest", countManifest, "--out", join(dir, "ckpt"), "--fp16"], { encoding: "utf8" });
  check("pair count mismatch vs manifest exits 2", countBad.status === 2 && /pairCount/.test(countBad.stderr), `exit ${countBad.status} ${countBad.stderr.slice(0, 200)}`);
  const noShaManifest = join(dir, "nosha.manifest.json");
  writeFileSync(noShaManifest, JSON.stringify({ heldOutCrates: ["tests/programs/cat"], pairCount: 1 }));
  const noSha = spawnSync("python3", [SCRIPT, "--data", data, "--manifest", noShaManifest, "--out", join(dir, "ckpt"), "--fp16"], { encoding: "utf8" });
  check("manifest without pairsSha256 exits 2", noSha.status === 2 && /pairsSha256/.test(noSha.stderr), `exit ${noSha.status}`);
  const missing = spawnSync("python3", [SCRIPT, "--data", join(dir, "nope.jsonl"), "--manifest", manifest, "--out", join(dir, "ckpt"), "--fp16"], { encoding: "utf8" });
  check("missing data/manifest fails closed", missing.status !== 0, `exit ${missing.status}`);
  const notBulk = spawnSync("python3", [SCRIPT, "--data", data, "--manifest", manifest, "--out", join(dir, "ckpt"), "--fp16", "--require-bulk"], { encoding: "utf8" });
  check("--require-bulk outside /data/bulk fails", notBulk.status !== 0 && /bulk/.test(notBulk.stderr), `exit ${notBulk.status}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (!allOk) {
  console.error("FAIL: train-spk2.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all train-spk2 cases");
}

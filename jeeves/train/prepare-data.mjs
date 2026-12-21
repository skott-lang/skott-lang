#!/usr/bin/env node
/**
 * SPK2 data preparation (E04-S06 round 2): regenerate the training
 * pairs from the pinned compiler tree, verify determinism, write
 * the committed lock files, and sync the generated data to r141.
 *
 * Corpus pattern: `pairs.jsonl` (verbatim upstream declaration/goal
 * text) is NEVER committed. Committed instead:
 *   - jeeves/train/data/LICENSES.csv      (path, licence, sha256
 *                                          per licence-clean source)
 *   - jeeves/train/data/pairs.manifest.json (compiler rev, extractor
 *                                          command, pair count,
 *                                          sha256 of pairs.jsonl,
 *                                          held-out crate list)
 * Modes:
 *   regenerate (on r38, against the pinned tree):
 *     node jeeves/train/prepare-data.mjs --root <rattleTree> \
 *       --out-dir <dir> --rev <40-hex> [--runs 2] [--sync-r141]
 *     runs the extractor twice, compares sha256 (must match),
 *     writes pairs.jsonl + LICENSES.csv + lemma-index.jsonl +
 *     pairs.manifest.json + inventory.json into --out-dir.
 *   check (anywhere):
 *     node jeeves/train/prepare-data.mjs --check \
 *       --pairs <pairs.jsonl> --manifest <pairs.manifest.json>
 *     recomputes the pairs sha256/count and fails (exit 1) on any
 *     mismatch with the manifest.
 *   --sync-r141 (after regenerate): rsyncs pairs.jsonl,
 *     pairs.manifest.json, LICENSES.csv, lemma-index.jsonl to
 *     skott@192.168.1.141:/data/bulk/spk2/data/.
 * Exit 0 ok; 1 verification/sync failure; 2 bad invocation.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const R141_DATA = "skott@192.168.1.141:/data/bulk/spk2/data/";
const HELD_OUT_PREFIXES = ["tests/programs/", "examples/"];

function fail2(message) {
  console.error(`[prepare-data] ${message}`);
  process.exit(2);
}
function fail1(message) {
  console.error(`[prepare-data] ${message}`);
  process.exit(1);
}

export function sha256Of(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** Held-out crate of a tree-relative file path, or null if training pool. */
export function heldOutCrate(file) {
  for (const prefix of HELD_OUT_PREFIXES) {
    if (file.startsWith(prefix)) {
      const seg = file.split("/");
      return prefix === "tests/programs/" ? seg.slice(0, 3).join("/") : seg.slice(0, 2).join("/");
    }
  }
  return null;
}

/** Split guard: no held-out-crate pair may appear in a training set. */
export function assertNoHeldOut(pairs, heldOutCrates) {
  const held = new Set(heldOutCrates);
  const leaks = pairs.filter((p) => {
    const c = heldOutCrate(p.file);
    return c !== null && held.has(c);
  });
  return leaks;
}

export function buildManifest({ rev, extractorCommand, pairCount, pairsSha256, heldOutCrates, licenceCleanCount, droppedNullGoalCount = 0 }) {
  return {
    schemaVersion: 1,
    compilerRev: rev,
    extractorCommand,
    pairCount,
    pairsDroppedNullGoal: droppedNullGoalCount,
    pairsSha256,
    licenceCleanCount,
    heldOutCrates: [...new Set(heldOutCrates)].sort(),
  };
}

export function checkManifest({ pairsText, manifest }) {
  const failures = [];
  const actualSha = sha256Of(pairsText);
  const lines = pairsText.split("\n").filter((l) => l.trim().length > 0);
  if (actualSha !== manifest.pairsSha256) failures.push(`pairs sha256 ${actualSha} != manifest ${manifest.pairsSha256}`);
  if (lines.length !== manifest.pairCount) failures.push(`pair count ${lines.length} != manifest ${manifest.pairCount}`);
  const held = new Set(manifest.heldOutCrates ?? []);
  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      console.error(`[prepare-data] invalid pair JSON`, error);
      failures.push("pairs.jsonl: invalid JSON line");
      break;
    }
    const c = heldOutCrate(row.file ?? "");
    if (c !== null && !held.has(c)) failures.push(`held-out crate ${c} missing from manifest heldOutCrates`);
  }
  return failures;
}

function parseArgs(argv) {
  const out = { root: null, outDir: null, rev: null, runs: 2, syncR141: false, check: false, pairs: null, manifest: null, extractor: join(HERE, "extract-pairs.mjs") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") out.root = argv[++i] ?? null;
    else if (a === "--out-dir") out.outDir = argv[++i] ?? null;
    else if (a === "--rev") out.rev = argv[++i] ?? null;
    else if (a === "--runs") out.runs = Number(argv[++i]);
    else if (a === "--sync-r141") out.syncR141 = true;
    else if (a === "--check") out.check = true;
    else if (a === "--pairs") out.pairs = argv[++i] ?? null;
    else if (a === "--manifest") out.manifest = argv[++i] ?? null;
    else if (a === "--extractor") out.extractor = argv[++i] ?? null;
    else fail2(`unknown argument ${JSON.stringify(a)}`);
  }
  return out;
}

function runExtractor(extractor, root, outDir, tag) {
  const pairsPath = join(outDir, `pairs.${tag}.jsonl`);
  const invPath = join(outDir, `inventory.${tag}.json`);
  const licPath = join(outDir, `LICENSES.${tag}.csv`);
  const idxPath = join(outDir, `lemma-index.${tag}.jsonl`);
  const r = spawnSync(process.execPath, [
    extractor, "--root", root, "--out", pairsPath, "--inventory", invPath,
    "--licenses-csv", licPath, "--lemma-index", idxPath,
  ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    console.error(`[prepare-data] extractor spawn failed`, r.error);
    fail1(`extractor failed to run (run ${tag})`);
  }
  if (r.status !== 0) {
    console.error(`[prepare-data] extractor exit ${r.status} (run ${tag})\n${r.stderr ?? ""}`);
    fail1(`extractor failed (run ${tag})`);
  }
  let inv;
  try {
    inv = JSON.parse(r.stdout);
  } catch (error) {
    console.error(`[prepare-data] extractor stdout not JSON (run ${tag})`, error);
    fail1(`extractor stdout invalid (run ${tag})`);
  }
  return { pairsPath, invPath, licPath, idxPath, inv };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.check) {
    if (!args.pairs || !args.manifest) fail2("--check requires --pairs and --manifest");
    let pairsText, manifest;
    try {
      pairsText = readFileSync(isAbsolute(args.pairs) ? args.pairs : join(process.cwd(), args.pairs), "utf8");
      manifest = JSON.parse(readFileSync(isAbsolute(args.manifest) ? args.manifest : join(process.cwd(), args.manifest), "utf8"));
    } catch (error) {
      console.error(`[prepare-data] cannot read check inputs`, error);
      fail1("check inputs unreadable");
    }
    const failures = checkManifest({ pairsText, manifest });
    if (failures.length > 0) {
      for (const f of failures) console.error(`FAIL: ${f}`);
      fail1("manifest check failed");
    }
    console.log(`PASS: pairs sha256 + count match manifest (${manifest.pairCount} pairs)`);
    return;
  }
  if (!args.root) fail2("--root <rattleTree> is required (or --check mode)");
  if (!args.outDir) fail2("--out-dir <dir> is required");
  if (!args.rev || !/^[0-9a-f]{40}$/.test(args.rev)) fail2("--rev <40-hex compiler rev> is required");
  if (!Number.isInteger(args.runs) || args.runs < 1) fail2("--runs must be a positive integer");
  mkdirSync(args.outDir, { recursive: true });

  const runs = [];
  for (let i = 1; i <= args.runs; i++) runs.push(runExtractor(args.extractor, args.root, args.outDir, `run${i}`));
  const hashes = runs.map((r) => sha256Of(readFileSync(r.pairsPath)));
  if (!hashes.every((h) => h === hashes[0])) fail1(`non-deterministic extractor output: ${hashes.join(" vs ")}`);
  const first = runs[0];
  const pairsText = readFileSync(first.pairsPath, "utf8");
  const licencesText = readFileSync(first.licPath, "utf8");
  const inv = first.inv;
  const heldOutCrates = new Set();
  for (const line of pairsText.split("\n")) {
    if (!line.trim()) continue;
    const c = heldOutCrate(JSON.parse(line).file);
    if (c) heldOutCrates.add(c);
  }
  // Held-out crates with source but no pair still stay reserved:
  // derive from LICENSES.csv source paths too.
  for (const line of licencesText.split("\n").slice(1)) {
    if (!line.trim()) continue;
    const c = heldOutCrate(line.split(",")[0]);
    if (c) heldOutCrates.add(c);
  }
  const extractorCommand = `node jeeves/train/extract-pairs.mjs --root ${args.root} --out pairs.jsonl --licenses-csv LICENSES.csv --lemma-index lemma-index.jsonl`;
  const manifest = buildManifest({
    rev: args.rev,
    extractorCommand,
    pairCount: inv.pairsInvocationLevel,
    droppedNullGoalCount: inv.pairsDroppedNullGoal ?? 0,
    pairsSha256: hashes[0],
    heldOutCrates: [...heldOutCrates],
    licenceCleanCount: inv.filesLicenceClean,
  });
  writeFileSync(join(args.outDir, "pairs.jsonl"), pairsText);
  writeFileSync(join(args.outDir, "LICENSES.csv"), licencesText);
  writeFileSync(join(args.outDir, "lemma-index.jsonl"), readFileSync(first.idxPath));
  writeFileSync(join(args.outDir, "pairs.manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(join(args.outDir, "inventory.json"), JSON.stringify(inv, null, 2) + "\n");
  console.log(`PASS: ${args.runs} extractor runs byte-identical sha256=${hashes[0]}`);
  console.log(`pairs: ${manifest.pairCount}; licence-clean sources: ${manifest.licenceCleanCount}; held-out crates: ${manifest.heldOutCrates.length}`);

  if (args.syncR141) {
    const files = ["pairs.jsonl", "pairs.manifest.json", "LICENSES.csv", "lemma-index.jsonl"].map((f) => join(args.outDir, f));
    const r = spawnSync("rsync", ["-av", "--", ...files, R141_DATA], { encoding: "utf8" });
    if (r.error || r.status !== 0) {
      console.error(`[prepare-data] rsync to r141 failed`, r.error ?? r.stderr ?? "");
      fail1("rsync to r141 failed");
    }
    console.log(`PASS: rsynced data to ${R141_DATA}`);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) main();

#!/usr/bin/env node
/**
 * Tests for check-licenses.mjs (E04-S06 round 2: corpus pattern —
 * LICENSES.csv lists each licence-clean SOURCE file by
 * path+licence+sha256; pairs.jsonl must never be committed).
 * Subprocess cases assert exit codes incl. reject branches.
 * Run: node jeeves/train/check-licenses.test.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CHECKER = join(HERE, "check-licenses.mjs");
const HEADER = "path,licence,sha256\n";
const SHA = "a".repeat(64);
const MANIFEST = JSON.stringify({ pairsSha256: "b".repeat(64), licenceCleanCount: 1 }) + "\n";

function base(d, csv) {
  writeFileSync(join(d, "LICENSES.csv"), csv);
  writeFileSync(join(d, "pairs.manifest.json"), MANIFEST);
}
function runCase(name, setup, expectExit) {
  const dir = mkdtempSync(join(tmpdir(), "skott-lic-"));
  try {
    setup(dir);
    const r = spawnSync(process.execPath, [CHECKER, dir], { encoding: "utf8" });
    const ok = r.status === expectExit;
    console.log(`${ok ? "PASS" : "FAIL"}: ${name} (exit ${r.status}, expected ${expectExit})`);
    if (!ok) console.log(r.stdout, r.stderr);
    return ok;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let allOk = true;
allOk &= runCase("listed source file + manifest passes", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\n`);
}, 0);
allOk &= runCase("pairs.jsonl present fails (must not be committed)", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\n`);
  writeFileSync(join(d, "pairs.jsonl"), "{}\n");
}, 1);
allOk &= runCase("bad sha256 fails", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,xyz\n`);
}, 1);
allOk &= runCase("placeholder licence fails", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,not found,${SHA}\n`);
}, 1);
allOk &= runCase("non-clean licence fails", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,GPL-3.0,${SHA}\n`);
}, 1);
allOk &= runCase("third_party source fails", (d) => {
  base(d, `${HEADER}library/x/third_party/V.antt,Apache-2.0,${SHA}\n`);
}, 1);
allOk &= runCase("unsorted rows fail", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}b/B.antt,MIT,${SHA}\na/A.antt,MIT,${SHA}\n`);
  writeFileSync(join(d, "pairs.manifest.json"), JSON.stringify({ pairsSha256: "b".repeat(64), licenceCleanCount: 2 }));
}, 1);
allOk &= runCase("manifest count mismatch fails", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\nlibrary/y/Lib.antt,MIT,${SHA}\n`);
}, 1);
allOk &= runCase("missing manifest fails", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\n`);
}, 1);
allOk &= runCase("missing LICENSES.csv fails", () => {}, 1);
allOk &= runCase("negative pairsDroppedNullGoal fails", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\n`);
  writeFileSync(join(d, "pairs.manifest.json"), JSON.stringify({ pairsSha256: "b".repeat(64), licenceCleanCount: 1, pairsDroppedNullGoal: -1 }));
}, 1);
allOk &= runCase("valid pairsDroppedNullGoal passes", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\n`);
  writeFileSync(join(d, "pairs.manifest.json"), JSON.stringify({ pairsSha256: "b".repeat(64), licenceCleanCount: 1, pairsDroppedNullGoal: 3685 }));
}, 0);
allOk &= runCase("symlink entry fails", (d) => {
  base(d, `${HEADER}library/x/Lib.antt,Apache-2.0,${SHA}\n`);
  writeFileSync(join(d, "real.jsonl"), "{}\n");
  symlinkSync(join(d, "real.jsonl"), join(d, "link.jsonl"));
}, 1);

if (!allOk) {
  console.error("FAIL: check-licenses.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all check-licenses cases");
}

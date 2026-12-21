#!/usr/bin/env node
/**
 * Tests for check-licenses.mjs (E04-S04 AC2). Each case builds a
 * temp dataset dir, runs the real checker as a subprocess, and
 * asserts the exit code — including the reject branches (unlisted
 * file, "not found" licence) that must FAIL without the fix.
 *
 * Run: node jeeves/train/check-licenses.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CHECKER = join(HERE, "check-licenses.mjs");
const HEADER = "path,licence,source,excluded\n";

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
allOk &= runCase("empty dataset passes (0 rows == 0 files)", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), HEADER);
}, 0);
allOk &= runCase("unlisted data file fails", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), HEADER);
  writeFileSync(join(d, "data.jsonl"), "{}\n");
}, 1);
allOk &= runCase("listed file with a real licence passes", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}data.jsonl,MIT,probe,false\n`);
  writeFileSync(join(d, "data.jsonl"), "{}\n");
}, 0);
allOk &= runCase('"not found" licence fails (must be excluded)', (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}data.jsonl,not found,probe,false\n`);
  writeFileSync(join(d, "data.jsonl"), "{}\n");
}, 1);
allOk &= runCase("missing LICENSES.csv fails", () => {}, 1);
allOk &= runCase("symlink entry fails even when its target is listed", (d) => {
  writeFileSync(join(d, "real.jsonl"), "{}\n");
  symlinkSync(join(d, "real.jsonl"), join(d, "link.jsonl"));
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}real.jsonl,MIT,probe,false\n`);
}, 1);
allOk &= runCase("licence TBD fails (placeholder)", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}data.jsonl,TBD,probe,false\n`);
  writeFileSync(join(d, "data.jsonl"), "{}\n");
}, 1);
allOk &= runCase("licence Unknown fails (placeholder, case-insensitive)", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}data.jsonl,Unknown,probe,false\n`);
  writeFileSync(join(d, "data.jsonl"), "{}\n");
}, 1);
allOk &= runCase("licence n/a fails (placeholder)", (d) => {
  writeFileSync(join(d, "LICENSES.csv"), `${HEADER}data.jsonl,n/a,probe,false\n`);
  writeFileSync(join(d, "data.jsonl"), "{}\n");
}, 1);

if (!allOk) {
  console.error("FAIL: check-licenses.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all check-licenses cases");
}

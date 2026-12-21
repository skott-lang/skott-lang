#!/usr/bin/env node
/**
 * Tests for qlora-probe.py argument/boundary branches (E04-S04).
 * The ok branch (real QLoRA run) is proven on r141 — see the
 * VRAM table in docs/jeeves-models.md — and cannot run on a
 * CUDA-less dev machine; this test pins the branches that must
 * fail closed anywhere:
 *   - missing required --model -> argparse exits non-zero
 *   - script parses under python3 (syntax gate)
 * A bogus model id on a CUDA host takes the probe's exception
 * branch (QLORA_RESULT ok=false, exit 1) — exercised live on r141
 * during E04-S04 by the two finalist runs' logs.
 *
 * Run: node jeeves/train/qlora-probe.test.mjs
 * Exit 0 = all cases pass. Skips (exit 0, noted) if python3 absent.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT = join(HERE, "qlora-probe.py");
let allOk = true;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  allOk &&= ok;
};

const syntax = spawnSync("python3", ["-c", `import ast; ast.parse(open(${JSON.stringify(SCRIPT)}).read())`], { encoding: "utf8" });
if (syntax.error && syntax.error.code === "ENOENT") {
  console.log("SKIP: python3 not available on this host");
  process.exit(0);
}
check("qlora-probe.py parses under python3", syntax.status === 0, syntax.stderr.trim().slice(0, 120));

const noArgs = spawnSync("python3", [SCRIPT], { encoding: "utf8" });
check("missing --model exits non-zero (argparse)", noArgs.status !== 0 && noArgs.status !== null, `exit ${noArgs.status}`);

// F1 branches (added in the cap fix round): the three-peak recording
// must exist in the probe — these fail on the pre-fix probe, which
// read only max_memory_allocated and took start/end snapshots.
const SRC = readFileSync(SCRIPT, "utf8");
check("probe records max_memory_reserved peak", SRC.includes("max_memory_reserved()"));
check("probe records peak_vram_bytes_largest (verdict peak)", SRC.includes("peak_vram_bytes_largest"));
check("probe samples nvidia-smi in a background thread during training", /threading\.Thread/.test(SRC) && SRC.includes("sample_smi"));

if (!allOk) {
  console.error("FAIL: qlora-probe.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all qlora-probe cases");
}

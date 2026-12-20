#!/usr/bin/env node
/**
 * E02-S07 AC6 proof: .rt and .rs sources through the compiler-adapter
 * generated crate wrapper, unproved then proved, both columns kept;
 * a program passing unproved and failing proved reported rejected.
 *
 * Runs ON r38 as the unprivileged `skott` user against a skott-owned copy
 * of the pinned compiler tree (never root, never the root-owned original).
 * The user-facing `skott check` command is E02-S08; this proves AC6
 * through the adapter API. Confirmation: by default the INTERIM-UNSAFE
 * gate reads the typed `yes` from /dev/tty (run under `ssh -tt`); set
 * SKOTT_AC6_CONFIRM_SEAM=yes only for a disclosed operator seam.
 *
 * Env: SKOTT_COMPILER_TREE, SKOTT_BAZEL, SKOTT_OUTPUT_USER_ROOT,
 *      SKOTT_RT_SOURCE, SKOTT_PROJECT_ROOT, SKOTT_ADAPTER_DIST.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const adapterDist =
  process.env.SKOTT_ADAPTER_DIST ??
  new URL("../packages/compiler-adapter/dist/index.js", import.meta.url).pathname;
const adapter = await import(adapterDist);

// Bazel workspace root (the rattle/ subdir of the checkout copy).
const compilerTree = process.env.SKOTT_COMPILER_TREE ?? "/data/skott-run/skott-gate/work/src/rattle";
const bazelPath = process.env.SKOTT_BAZEL ?? "/data/skott/toolchain/bin/bazel";
const outputUserRoot = process.env.SKOTT_OUTPUT_USER_ROOT ?? "/data/skott-run/skott-gate/bazel-root";
const projectRoot = process.env.SKOTT_PROJECT_ROOT ?? "/data/skott-run/e02s07/project";
const rtSource = process.env.SKOTT_RT_SOURCE ?? "/data/skott-run/e02s07/src/main.rt";
const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

mkdirSync(projectRoot, { recursive: true });
const rtContent = readFileSync(rtSource, "utf8");
const rsPath = join(compilerTree, "tests/language/patterns/guarded_mutable/main.rs");
if (!existsSync(rsPath)) throw new Error(`rs source not found in compiler tree copy: ${rsPath}`);
const rsContent = readFileSync(rsPath, "utf8");
// Rejected programme: flip the ensures of ready() — compiles unproved,
// fails the proved obligation.
const rejectedContent = rtContent.replace("result ≡ true", "result ≡ false");
if (rejectedContent === rtContent) throw new Error("mutation did not apply to rt source");

const confirmSeam = process.env.SKOTT_AC6_CONFIRM_SEAM === "yes";
const seams = {
  stdinIsTTY: confirmSeam || process.stdin.isTTY === true,
  stdoutIsTTY: confirmSeam || process.stdout.isTTY === true,
  openDevTty: () => {
    try {
      const fd = openSync("/dev/tty", "r+");
      closeSync(fd);
      return true;
    } catch {
      return confirmSeam;
    }
  },
  promptYes: () => {
    if (confirmSeam) {
      console.log("NOTE: SKOTT_AC6_CONFIRM_SEAM=yes — operator seam confirms unsandboxed (disclosed in gate record)");
      return "yes\n";
    }
    const fd = openSync("/dev/tty", "r+");
    try {
      const buf = Buffer.alloc(256);
      const n = readSync(fd, buf, 0, buf.length, null);
      return buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  },
  getEuid: () => (typeof process.geteuid === "function" ? process.geteuid() : -1),
  hostname: () => "nodesv1",
  sandboxAvailable: () => false,
  now: () => new Date().toISOString(),
  writeStderr: (t) => process.stderr.write(t),
};

// Aux crate files (proofs/*.antt etc.) travelling with the .rt source.
function auxFiles(baseDir, relBase) {
  const out = [];
  if (!existsSync(baseDir)) return out;
  for (const name of readdirSync(baseDir)) {
    const abs = join(baseDir, name);
    const rel = `${relBase}/${name}`;
    if (statSync(abs).isDirectory()) out.push(...auxFiles(abs, rel));
    else out.push({ path: rel, content: readFileSync(abs, "utf8") });
  }
  return out;
}
const rtDir = process.env.SKOTT_RT_DIR ?? "/data/skott-run/e02s07/src/c03_bool_true";
const rtAux = [...auxFiles(join(rtDir, "proofs"), "proofs"), ...auxFiles(join(rtDir, "specs"), "specs")];

const sources = [
  { path: "main.rt", content: rtContent, aux: rtAux },
  { path: "guarded_mutable/main.rs", content: rsContent },
  { path: "rejected.rt", content: rejectedContent, aux: rtAux },
];

const result = await adapter.rattleAnthropicAdapter.check(sources, {
  rev: REV,
  compilerTree,
  bazelPath,
  outputUserRoot,
  projectRoot,
  actor: "cli",
  unsafeNoSandbox: true,
  seams,
});

console.log("source | kind | unproved | proved | verdict");
for (const row of result.rows) {
  const col = (c) => (c === null ? "not-run" : c.ok ? "ok" : "fail");
  console.log(`${row.source} | ${row.kind} | ${col(row.unproved)} | ${col(row.proved)} | ${row.verdict}`);
  for (const d of [...(row.unproved?.diagnostics ?? []), ...(row.proved?.diagnostics ?? [])]) {
    console.log(`  diag ${d.code} ${d.file}:${d.span.startLine}:${d.span.startCol} ${d.message}`);
  }
}
console.log(`AC6_RESULT ${JSON.stringify(result.rows.map((r) => ({ source: r.source, kind: r.kind, unproved: r.unproved?.ok ?? null, proved: r.proved?.ok ?? null, verdict: r.verdict })))}`);

const [rt, rs, rejected] = result.rows;
const pass =
  rt?.verdict === "accepted" && rt.unproved?.ok === true && rt.proved?.ok === true &&
  rs?.verdict === "accepted" && rs.unproved?.ok === true && rs.proved?.ok === true &&
  rejected?.verdict === "rejected" && rejected.unproved?.ok === true && rejected.proved?.ok === false;
console.log(pass ? "AC6 PROOF PASS" : "AC6 PROOF FAIL");
process.exitCode = pass ? 0 : 1;

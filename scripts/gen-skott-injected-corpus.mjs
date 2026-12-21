#!/usr/bin/env node
/**
 * Generate corpus/failing/skott-<id>/ (E03-S09; moved into
 * corpus/failing/ by E02-S09 AC3 so `ls corpus/failing | wc -l`
 * counts the injected set): deterministic defect injection
 * into .skott sources (dev programs + contract twins), transpiled locally,
 * built on r38 as user `skott` against the pinned compiler tree, raw
 * compiler text captured verbatim into committed fixtures. Tests then run
 * offline: apply edit.json -> transpile -> parse -> mapDiagnostic.
 *
 * Deterministic: the CASES table below is fixed (no RNG); rerunning
 * regenerates byte-identical fixtures (compiler text may differ only if
 * the pinned compiler changes). Labels (expected code) come from the
 * injected defect's intended class; .skott coordinates come from the
 * compiler span mapped through the protocol SourceMap (`mapDiagnostic`),
 * never from the diagnostics parser under test.
 *
 * Usage: node scripts/gen-skott-injected-corpus.mjs [case-id ...]
 * Env: SKOTT_R38_HOST (default 192.168.1.40),
 *      SKOTT_COMPILER_TREE (default /data/skott-run/skott-gate/work/src/rattle),
 *      SKOTT_BAZEL (default /data/skott/toolchain/bin/bazel).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transpile, SUPPORTED_EDITION } from "../packages/transpiler/dist/index.js";
import { mapDiagnostic, toUtf16Col } from "../packages/protocol/dist/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const HOST = process.env.SKOTT_R38_HOST ?? "192.168.1.40";
const TREE = process.env.SKOTT_COMPILER_TREE ?? "/data/skott-run/skott-gate/work/src/rattle";
const BAZEL = process.env.SKOTT_BAZEL ?? "/data/skott/toolchain/bin/bazel";
const GATE = "/data/skott-run/skott-gate";
const COLUMN_UNIT = "codepoint"; // measured on r38, docs/gates/M0-spk4.md

const CODES = {
  parse: "RATTLE-PARSE",
  type: "RATTLE-TYPE-BORROW",
  proof: "RATTLE-PROOF-OBLIGATION",
  link: "RATTLE-BUILD-LINK",
};

/**
 * (id, sourceRelPath under repo root, class, mode, oldText, newText, isContract)
 * oldText must occur exactly once in the source. For parse cases the defect
 * is a verbatim `rt { ... }` block (transpiler emits it byte-for-byte), so
 * the rattle front end is what rejects it. Proof cases build the proved
 * target with the contract's proofs/ (+specs/) aux files.
 */
const CASES = [
  // ---- type (5) ----
  [
    "bank-type-div",
    "corpus/programs/dev/bank.skott",
    "type",
    "unproved",
    "cents / 100",
    "cents / true",
    false,
  ],
  [
    "rpn-type-plus",
    "corpus/programs/dev/rpn.skott",
    "type",
    "unproved",
    "left + right",
    "left + true",
    false,
  ],
  [
    "grades-type-best",
    "corpus/programs/dev/grades.skott",
    "type",
    "unproved",
    "let best = student.Scores.Iter().Max().Unwrap();",
    "let best: bool = student.Scores.Iter().Max().Unwrap();",
    false,
  ],
  [
    "shapes-type-total",
    "corpus/programs/dev/shapes.skott",
    "type",
    "unproved",
    "let total: f64 = shapes.Iter().Map((s) => s.Area()).Sum();",
    "let total: bool = shapes.Iter().Map((s) => s.Area()).Sum();",
    false,
  ],
  [
    "settings-type-darkmode",
    "corpus/programs/dev/settings_parser.skott",
    "type",
    "unproved",
    'settings.DarkMode = value == "yes" || value == "true"',
    "settings.DarkMode = value",
    false,
  ],
  // ---- parse via verbatim rt{} (5) ----
  [
    "bank-parse-main",
    "corpus/programs/dev/bank.skott",
    "parse",
    "unproved",
    "fn main(): Result<(), Box<dyn std::error::Error>> {",
    "rt { fn broken_s09( ; }\nfn main(): Result<(), Box<dyn std::error::Error>> {",
    false,
  ],
  [
    "grades-parse-main",
    "corpus/programs/dev/grades.skott",
    "parse",
    "unproved",
    "fn main() {",
    "rt { fn broken_s09( ; }\nfn main() {",
    false,
  ],
  [
    "todo-parse-main",
    "corpus/programs/dev/todo.skott",
    "parse",
    "unproved",
    "fn main() {",
    "rt { fn broken_s09( ; }\nfn main() {",
    false,
  ],
  [
    "wordfreq-parse-main",
    "corpus/programs/dev/word_frequency.skott",
    "parse",
    "unproved",
    "fn main() {",
    "rt { fn broken_s09( ; }\nfn main() {",
    false,
  ],
  [
    "meter-parse-main",
    "corpus/programs/dev/meter_ring_buffer.skott",
    "parse",
    "unproved",
    "fn main() {",
    "rt { fn broken_s09( ; }\nfn main() {",
    false,
  ],
  // ---- proof via contract twins, proved builds (5) ----
  [
    "c01-proof-twice",
    "corpus/contracts/c01_now_twice/main.skott",
    "proof",
    "proved",
    "ensures result == now(x) + now(x);",
    "ensures result == now(x) + now(x) + 1;",
    true,
  ],
  [
    "c02-proof-turnup",
    "corpus/contracts/c02_volume_up/main.skott",
    "proof",
    "proved",
    "ensures result == 42;",
    "ensures result == 43;",
    true,
  ],
  [
    "c03-proof-ready",
    "corpus/contracts/c03_bool_true/main.skott",
    "proof",
    "proved",
    "ensures result == true;",
    "ensures result == false;",
    true,
  ],
  [
    "c04-proof-addsmall",
    "corpus/contracts/c04_and_times/main.skott",
    "proof",
    "proved",
    "ensures result == x + y;",
    "ensures result == x + y + 1;",
    true,
  ],
  [
    "c05-proof-inc",
    "corpus/contracts/c05_specs_inc/main.skott",
    "proof",
    "proved",
    "ensures result == specs.Inc(x);",
    "ensures result == specs.Inc(x) + 1;",
    true,
  ],
  // ---- mixed (5) ----
  [
    "rpn-link-nomain",
    "corpus/programs/dev/rpn.skott",
    "link",
    "unproved",
    "fn main() {",
    "fn not_main() {",
    false,
  ],
  [
    "meter-type-total",
    "corpus/programs/dev/meter_ring_buffer.skott",
    "type",
    "unproved",
    "let total: u32 = this.Items.Iter().Map((item) => item.Amount()).Sum();",
    "let total: bool = this.Items.Iter().Map((item) => item.Amount()).Sum();",
    false,
  ],
  [
    "fraction-type-mod",
    "corpus/programs/dev/fraction_arithmetic.skott",
    "type",
    "unproved",
    "Gcd(b, a % b)",
    "Gcd(b, a % true)",
    false,
  ],
  [
    "search-type-current",
    "corpus/programs/dev/search_tree.skott",
    "type",
    "unproved",
    "let mut current = in this.Root;",
    "let mut current: bool = in this.Root;",
    false,
  ],
  [
    "todo-type-done",
    "corpus/programs/dev/todo.skott",
    "type",
    "unproved",
    "?.Done = true;",
    "?.Done = 1;",
    false,
  ],
  // ---- exploratory shapes for parser hardening (4) ----
  [
    "rpn-type-nomethod",
    "corpus/programs/dev/rpn.skott",
    "type",
    "unproved",
    "stack.Push(n);",
    "stack.PushMissing(n);",
    false,
  ],
  [
    "bank-type-nofield",
    "corpus/programs/dev/bank.skott",
    "type",
    "unproved",
    "this.Accounts.Len()",
    "this.NopeAccounts.Len()",
    false,
  ],
  [
    "grades-type-arity",
    "corpus/programs/dev/grades.skott",
    "type",
    "unproved",
    "student.Scores.Iter()",
    "student.Scores.Iter(1)",
    false,
  ],
  [
    "c06-proof-bound3",
    "corpus/contracts/c06_quantifier/main.skott",
    "proof",
    "proved",
    "pub total fn Bound3(n: u32): u32\n  requires n == 3;\n  ensures result == 3;",
    "pub total fn Bound3(n: u32): u32\n  requires n == 3;\n  ensures result == 4;",
    true,
  ],
];

function ssh(args, inputText) {
  const r = spawnSync(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "LogLevel=ERROR",
      `skott@${HOST}`,
      ...args,
    ],
    { input: inputText, encoding: "utf8", timeout: 960_000 },
  );
  if (r.error) throw r.error;
  return r;
}

function scp(localPath, remotePath) {
  const r = spawnSync(
    "scp",
    ["-o", "BatchMode=yes", "-o", "LogLevel=ERROR", localPath, `skott@${HOST}:${remotePath}`],
    { encoding: "utf8", timeout: 180_000 },
  );
  if (r.status !== 0) throw new Error(`scp ${localPath} -> ${remotePath} failed: ${r.stderr}`);
}

function setupCrate(caseId, isContract) {
  const dir = `${TREE}/tests/skott_e03s09/${caseId}`;
  const crate = caseId.replaceAll("-", "_");
  const build = [
    'load("//bazel:rules.bzl", "rattle_binary")',
    "",
    `rattle_binary(name = \"${crate}\", deps = [\"//library/std\"])`,
    "",
    `rattle_binary(name = \"${crate}_unproved\", proved = False, deps = [\"//library/std\"])`,
    "",
  ].join("\n");
  const script = `cd ${TREE} && d=tests/skott_e03s09/${caseId} && mkdir -p $d/src && printf '%s' '${build.replace(/'/g, "'\\''")}' > $d/BUILD.bazel\n`;
  const r = ssh(["bash", "-s"], script);
  if (r.status !== 0) throw new Error(`crate setup failed for ${caseId}: ${r.stdout}${r.stderr}`);
  return dir;
}

function auxRemoteFiles(sourceRel) {
  const base = join(ROOT, dirname(sourceRel));
  const out = [];
  for (const sub of ["proofs", "specs"]) {
    const dir = join(base, sub);
    if (!existsSync(dir)) continue;
    const walk = (d, rel) => {
      for (const name of readdirSync(d).sort()) {
        const abs = join(d, name);
        const r2 = `${rel}/${name}`;
        if (statSync(abs).isDirectory()) walk(abs, r2);
        else out.push({ local: abs, rel: r2 });
      }
    };
    walk(dir, sub);
  }
  return out;
}

function remoteBuild(caseId, target) {
  const script =
    `cd ${TREE} && export HOME=${GATE}/home && nice -n 15 taskset -c 0-23 ${BAZEL} ` +
    `--output_user_root=${GATE}/bazel-root build '//tests/skott_e03s09/${caseId}:${target}' 2>&1\n`;
  const r = ssh(["bash", "-s"], script);
  return { rc: r.status ?? 1, log: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function extractBlock(log) {
  const lines = log.split("\n");
  const start = lines.findIndex((l) => l.startsWith("error:"));
  if (start < 0) return null;
  let end = start;
  for (let i = start; i < lines.length; i++) {
    if (/^found \d+ errors?$/.test(lines[i].trim())) {
      end = i;
      break;
    }
    end = i;
  }
  return `${lines
    .slice(start, end + 1)
    .join("\n")
    .trimEnd()}\n`;
}

/** Loose intended-class marker check (independent of the parser under test). */
function checkClass(cls, block) {
  const msg = (block.split("\n").find((l) => l.startsWith("error: ")) ?? "").slice(7);
  if (cls === "proof") return /has goals that (proofs\/|its tactic)/.test(block);
  if (cls === "link")
    return /already taken|must be defined in the crate's root|doesn't implement `Termination`|does not implement/.test(
      block,
    );
  if (cls === "parse")
    return (
      /^expected (a |an |another token|`\{|this brace)/.test(msg) ||
      (/^expected `/.test(msg) && !/^expected `[^`]+`, found /.test(msg))
    );
  if (cls === "type") {
    if (/has goals that/.test(block)) return false;
    return (
      /^expected `[^`]+`, found /.test(msg) ||
      /doesn't implement|does not implement|has no method|no method|can't be indexed|is not in scope|nothing named|not in scope|no field|visible field|no associated|takes \d+ arguments|doesn't have a method|not found in|unresolved|cannot find|mismatched|cannot assign|immutable/.test(
        msg,
      )
    );
  }
  return false;
}

/** (rtLine, rtColCodepoint) from compiler text; proof spans point at the fn. */
function compilerSpan(block) {
  const m = /--> \S+:(\d+):(\d+)/.exec(block);
  if (!m) return null;
  return { line: Number(m[1]), col: Number(m[2]) };
}

function snippetLine(rtText, line) {
  return rtText.split("\n")[line - 1] ?? "";
}

function main() {
  const only = new Set(process.argv.slice(2));
  const cases = CASES.filter((c) => only.size === 0 || only.has(c[0]));
  if (cases.length === 0) {
    console.error("no cases selected");
    process.exit(2);
  }
  const tmp = "/tmp/skott-e03s09-gen";
  mkdirSync(tmp, { recursive: true });
  for (const [id, sourceRel, cls, mode, oldText, newText, isContract] of cases) {
    const srcText = readFileSync(join(ROOT, sourceRel), "utf8");
    const hits = srcText.split(oldText).length - 1;
    if (hits !== 1)
      throw new Error(`FAIL ${id}: oldText occurs ${hits} times (want 1): ${oldText}`);
    const editIdx = srcText.indexOf(oldText);
    const editLine = srcText.slice(0, editIdx).split("\n").length;
    const mutated = srcText.replace(oldText, newText);
    const fileName = sourceRel.split("/").pop();
    const out = transpile(mutated, { file: fileName, edition: SUPPORTED_EDITION });
    const tDiags = out.diagnostics.filter((d) => d.severity === "error");
    if (!out.rt || tDiags.length > 0) {
      throw new Error(
        `FAIL ${id}: transpile diagnostics: ${JSON.stringify(tDiags.map((d) => d.code))}`,
      );
    }
    if (process.env.SKOTT_GEN_DRY === "1") {
      console.log(`DRY ${id} editLine=${editLine} rtLines=${out.rt.split("\n").length}`);
      continue;
    }
    const crateDir = setupCrate(id, isContract);
    const mutPath = join(tmp, `${id}.rt`);
    writeFileSync(mutPath, out.rt);
    scp(mutPath, `${crateDir}/src/main.rt`);
    for (const aux of isContract ? auxRemoteFiles(sourceRel) : []) {
      const destDir = `${crateDir}/${dirname(aux.rel)}`;
      ssh(["bash", "-s"], `mkdir -p ${destDir}\n`);
      scp(aux.local, `${crateDir}/${aux.rel}`);
    }
    const crate = id.replaceAll("-", "_");
    const target = mode === "proved" ? crate : `${crate}_unproved`;
    const { rc, log } = remoteBuild(id, target);
    const block = extractBlock(log);
    if (rc === 0 || block === null || !checkClass(cls, block)) {
      console.error(`FAIL ${id}: rc=${rc} class-marker mismatch for ${cls}`);
      console.error(
        log
          .split("\n")
          .filter((l) => l.startsWith("error:") || l.includes("-->") || l.includes("goal "))
          .slice(0, 20)
          .join("\n"),
      );
      console.error("--- log tail ---\n" + log.split("\n").slice(-25).join("\n"));
      process.exit(1);
    }
    const span = compilerSpan(block);
    let skottLine = null;
    let rtLine = null;
    let rtCol = null;
    if (span !== null) {
      rtLine = span.line;
      const utf16 = toUtf16Col(snippetLine(out.rt, span.line), span.col, COLUMN_UNIT);
      rtCol = utf16;
      // Proof diagnostics point at the function head; the goal line in
      // the block redirects the map to the failing contract clause
      // (E02-S09 round 2), so expected.json then carries that clause's
      // .skott line/column, like every other class carries its defect.
      const goalText = /^\s+goal\s+.*$/m.exec(block)?.[0];
      const mapped = mapDiagnostic(
        out.map,
        { startLine: span.line, startCol: utf16, endLine: span.line, endCol: utf16 + 1 },
        out.rt,
        { goalText },
      );
      if (mapped.origin === "skott") {
        skottLine = mapped.span.startLine;
        if (mapped.contractLink !== undefined) rtCol = mapped.span.startCol;
      }
    }
    const caseDir = join(ROOT, "corpus/failing", `skott-${id}`);
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(
      join(caseDir, "edit.json"),
      `${JSON.stringify(
        {
          source: sourceRel,
          file: fileName,
          edits: [{ line: editLine, old: oldText, new: newText }],
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(join(caseDir, "compiler.txt"), block);
    writeFileSync(
      join(caseDir, "defect.md"),
      `# ${id}\n\nInjected ${cls} defect into ${sourceRel} line ${editLine}: replace ${JSON.stringify(oldText)} with ${JSON.stringify(newText)}.\n\nBuild: bazel build //tests/skott_e03s09/${id}:${target} on r38 as skott, compiler rev ${REV} (transpiled locally by @skott-lang/transpiler).\n`,
    );
    // Injected-token range (E02-S09 AC2): columns (UTF-16, end
    // exclusive) occupied by the replacement text in the mutated
    // source, derived from edit.json's old/new texts.
    const mutUpto = mutated.slice(0, editIdx);
    const tokenLine = mutUpto.split("\n").length;
    const tokenStartCol = editIdx - (mutUpto.lastIndexOf("\n") + 1) + 1;
    const endAbs = editIdx + newText.length;
    const endUpto = mutated.slice(0, endAbs);
    const tokenEndLine = endUpto.split("\n").length;
    const tokenEndCol = endAbs - (endUpto.lastIndexOf("\n") + 1) + 1;
    writeFileSync(
      join(caseDir, "expected.json"),
      `${JSON.stringify(
        {
          code: CODES[cls],
          file: fileName,
          line: skottLine,
          column: rtCol,
          columnUnit: COLUMN_UNIT,
          origin: "skott",
          rtLine,
          editLine,
          tokenLine,
          tokenStartCol,
          tokenEndLine,
          tokenEndCol,
        },
        null,
        2,
      )}\n`,
    );
    console.log(
      `OK ${id} rc=${rc} rt=${rtLine}:${rtCol} skottLine=${skottLine} editLine=${editLine} :: ${block.split("\n")[0]}`,
    );
  }
}

main();

#!/usr/bin/env node
/**
 * SPK2 data inventory + (goal, lemmas) extractor (E04-S06 AC0).
 *
 * Walks the pinned Rattle tree (`rattle/` subtree) and counts
 * licence-clean `.antt` files and (goal, lemmas used) pairs, where
 * a pair is one tactic invocation (`grind`, `simp`, `rw`,
 * `search`, ...) whose lemma list contains at least one name that
 * resolves in the lemma universe (a name declared `pub`/`abbrev`/
 * `unfoldable`/`instance` somewhere in the tree, or imported via a
 * `from ... use ...` line) and is not a ruleset alias or a
 * hypothesis fact (`known.*`, `way.*`, ...). The pair's goal text
 * is the enclosing declaration's signature line, reconstructed
 * statically from source — per-step intermediate goals (what a
 * partial `rw`/`simp` leaves behind) exist only as compiler output
 * (`antt info` on a hole, or the `.dev` open-goal printout) and are
 * NOT reconstructed here.
 *
 * Exclusions (never counted, recorded separately):
 *   - any path segment `third_party` (vendored trees, other licences);
 *   - `reference/mounts/` (generated copies of specs);
 *   - symlinked files/directories (counted, never followed);
 *   - files importing from a `Mathlib` module, or under a `mathlib`
 *     path segment (Mathlib-derived training data is out of scope).
 * Licence per file: the `SPDX-License-Identifier` header when
 * present; otherwise the tree licence (Apache-2.0, `rattle/LICENSE`)
 * is recorded as `tree` so header-less files stay visible in the
 * inventory instead of silently passing or failing.
 *
 * Output is deterministic: pair rows are sorted by
 * (file, declaration, goal, tactic, lemmas) using codepoint
 * comparison (never locale order), lemma lists are sorted, and
 * the inventory's tie-breaks are by name — so two runs on the
 * same pinned tree produce byte-identical pairs.jsonl (the
 * manifest sha256 in pairs.manifest.json pins this).
 *
 * Usage:
 *   node jeeves/train/extract-pairs.mjs --root <rattleTree> \
 *     [--out pairs.jsonl] [--inventory inventory.json] \
 *     [--licenses-csv LICENSES.csv] [--lemma-index lemma-index.jsonl]
 * Prints the inventory JSON to stdout. Exit 0 on success; 2 on a
 * bad invocation (missing root, unreadable tree) — fail closed,
 * never a partial inventory presented as complete.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TACTICS = ["grind_qf", "grind", "simp", "rw", "grw", "search", "hlevel", "first_of"];
const TACTIC_SET = new Set(TACTICS);
const FACT_ROOTS = new Set(["known", "way", "it", "same", "this", "result", "now"]);
const CLEAN_LICENCES = new Set(["Apache-2.0", "MIT", "tree"]);

function fail(message) {
  console.error(`[extract-pairs] ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = { root: null, outPath: null, inventoryPath: null, licensesCsvPath: null, lemmaIndexPath: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") out.root = argv[++i] ?? null;
    else if (a === "--out") out.outPath = argv[++i] ?? null;
    else if (a === "--inventory") out.inventoryPath = argv[++i] ?? null;
    else if (a === "--licenses-csv") out.licensesCsvPath = argv[++i] ?? null;
    else if (a === "--lemma-index") out.lemmaIndexPath = argv[++i] ?? null;
    else fail(`unknown argument ${JSON.stringify(a)}`);
  }
  if (!out.root) fail("--root <rattleTree> is required");
  return out;
}

/** Codepoint compare (locale-independent, so hashes reproduce anywhere). */
export function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic pair order: identical input trees -> identical bytes. */
export function sortPairs(pairs) {
  return [...pairs].sort(
    (x, y) =>
      cmpStr(x.file, y.file) ||
      cmpStr(x.declaration ?? "", y.declaration ?? "") ||
      cmpStr(x.goal ?? "", y.goal ?? "") ||
      cmpStr(x.tactic, y.tactic) ||
      cmpStr(x.lemmas.join("\u0000"), y.lemmas.join("\u0000")),
  );
}

/** Split a tactic argument list on top-level commas. */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim().length > 0) parts.push(cur);
  return parts;
}

const IDENT = /^[A-Za-z_][\w'-]*(\.[A-Za-z_][\w'-]*)*$/;

/** Lemma candidates in one tactic argument list (facts/tactics dropped). */
export function lemmaCandidates(argText) {
  const out = [];
  for (const part of splitTopLevel(argText)) {
    const p = part.trim().replace(/^←\s*/, "").trim();
    if (!p) continue;
    const head = p.split(/\s+/)[0].replace(/[)]$/, "");
    if (!IDENT.test(head)) continue;
    const first = head.split(".")[0];
    if (FACT_ROOTS.has(first)) continue;
    if (TACTIC_SET.has(head)) continue;
    out.push(head);
  }
  return out;
}

/** Balanced-paren tactic invocations: [{tactic, args, offset}]. */
export function tacticInvocations(text) {
  const out = [];
  const re = new RegExp(`\\b(${TACTICS.join("|")})\\b\\s*(?:only\\s*)?\\(`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index + m[0].length;
    let depth = 1;
    let j = start;
    while (j < text.length && depth > 0) {
      if (text[j] === "(") depth++;
      else if (text[j] === ")") depth--;
      j++;
    }
    if (depth !== 0) continue;
    out.push({ tactic: m[1], args: text.slice(start, j - 1), offset: m.index });
  }
  return out;
}

const DECLARED_RE =
  /^(?:(?:pub|abbrev|unfoldable|instance)\s+)*([^\s:=({][^\s:=({]*)\s*(?:\{[^}]*\})?\s*(?:\([^)]*\)\s*)*:\s*(.*)$/;
const RULESET_RE = /^((?:pub|abbrev)\s+)?ruleset\s+([^\s=]+)\s*=/;
const USE_RE = /^from\s+\S+\s+use\s+(.+)$/;

/** Declared names, ruleset aliases and imported names in one file. */
export function scanNames(text) {
  const declared = new Set();
  const rulesets = new Set();
  const imported = new Set();
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const rs = line.match(RULESET_RE);
    if (rs) rulesets.add(rs[2]);
    const dm = line.match(DECLARED_RE);
    if (dm && !["mod", "data", "record", "where"].includes(dm[1])) declared.add(dm[1]);
    const um = line.match(USE_RE);
    if (um) {
      for (const part of splitTopLevel(um[1].replace(/\s+as\s+\S+/g, ""))) {
        const head = part.trim().split(/\s+/)[0];
        if (head && IDENT.test(head) && !FACT_ROOTS.has(head.split(".")[0])) imported.add(head);
      }
    }
  }
  return { declared, rulesets, imported };
}

/** Enclosing declaration signature line for a character offset. */
function enclosingGoal(lines, starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid].offset <= offset) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (best < 0) return { declaration: null, goal: null };
  const lineIdx = starts[best].line;
  const goal = lines[lineIdx].trim().slice(0, 300);
  return { declaration: starts[best].name, goal };
}

function walk(root) {
  const files = [];
  let symlinks = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      console.error(`[extract-pairs] cannot read ${dir}`, error);
      fail(`unreadable directory ${dir} (inventory would be partial)`);
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      const rel = relative(root, full).split(sep).join("/");
      if (e.isSymbolicLink()) {
        if (e.name.endsWith(".antt")) symlinks++;
        continue;
      }
      if (e.isDirectory()) {
        if (e.name === ".git" || e.name.startsWith("bazel-")) continue;
        stack.push(full);
      } else if (e.isFile() && e.name.endsWith(".antt")) {
        files.push({ full, rel });
      }
    }
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, symlinks };
}

export function inventory(root) {
  let st;
  try {
    st = statSync(root);
  } catch (error) {
    console.error(`[extract-pairs] cannot stat root ${root}`, error);
    fail(`root ${root} not found`);
  }
  if (!st.isDirectory()) fail(`root ${root} is not a directory`);

  const { files, symlinks } = walk(root);
  const excluded = { thirdParty: 0, referenceMounts: 0, mathlib: 0 };
  const kept = [];
  const texts = new Map();
  const universe = new Set();
  const rulesets = new Set();
  for (const f of files) {
    const segments = f.rel.split("/");
    if (segments.includes("third_party")) {
      excluded.thirdParty++;
      continue;
    }
    if (f.rel.startsWith("reference/mounts/")) {
      excluded.referenceMounts++;
      continue;
    }
    let bytes;
    try {
      bytes = readFileSync(f.full);
    } catch (error) {
      console.error(`[extract-pairs] cannot read ${f.full}`, error);
      fail(`unreadable file ${f.rel}`);
    }
    const text = bytes.toString("utf8");
    f.sha256 = createHash("sha256").update(bytes).digest("hex");
    if (segments.includes("mathlib") || /^from\s+Mathlib\b/m.test(text)) {
      excluded.mathlib++;
      continue;
    }
    texts.set(f.rel, text);
    kept.push(f);
    const names = scanNames(text);
    for (const n of names.declared) universe.add(n);
    for (const n of names.imported) universe.add(n);
    for (const n of names.rulesets) rulesets.add(n);
  }
  for (const r of rulesets) universe.delete(r);

  const byLicence = {};
  const pairs = [];
  const declPairKeys = new Set();
  const uniquePairKeys = new Set();
  const lemmaFreq = new Map();
  let filesWithPairs = 0;
  let pairsDroppedNullGoal = 0;
  for (const f of kept) {
    const text = texts.get(f.rel);
    const head = text.slice(0, 4000);
    const spdx = head.match(/SPDX-License-Identifier:\s*(\S+)/);
    const licence = spdx ? spdx[1] : "tree";
    byLicence[licence] = (byLicence[licence] ?? 0) + 1;
    if (!CLEAN_LICENCES.has(licence)) continue;

    const lines = text.split("\n");
    const starts = [];
    let offset = 0;
    const lineOffsets = [];
    for (const l of lines) {
      lineOffsets.push(offset);
      offset += l.length + 1;
    }
    lines.forEach((line, i) => {
      const dm = line.match(DECLARED_RE);
      if (dm && !["mod", "data", "record", "where"].includes(dm[1])) {
        starts.push({ line: i, name: dm[1], offset: lineOffsets[i] });
      }
    });

    let filePairs = 0;
    for (const inv of tacticInvocations(text)) {
      const lemmas = [...new Set(lemmaCandidates(inv.args).filter((n) => universe.has(n)))].sort();
      if (lemmas.length === 0) continue;
      const { declaration, goal } = enclosingGoal(lines, starts, inv.offset);
      if (goal === null || goal.trim() === "") {
        pairsDroppedNullGoal++;
        continue;
      }
      pairs.push({ file: f.rel, declaration, goal, tactic: inv.tactic, lemmas });
      filePairs++;
      if (declaration) declPairKeys.add(`${f.rel}::${declaration}`);
      uniquePairKeys.add(`${goal}::${lemmas.join(",")}`);
      for (const l of lemmas) lemmaFreq.set(l, (lemmaFreq.get(l) ?? 0) + 1);
    }
    if (filePairs > 0) filesWithPairs++;
  }

  // Crate pools: second-level dirs holding .antt files, per area.
  const pools = {};
  for (const f of kept) {
    const seg = f.rel.split("/");
    let pool = null;
    let crate = null;
    if (seg[0] === "tests" && seg[1] === "programs" && seg[2]) {
      pool = "tests/programs";
      crate = seg[2];
    } else if ((seg[0] === "library" || seg[0] === "examples" || seg[0] === "logic") && seg[1]) {
      pool = seg[0];
      crate = seg[1];
    }
    if (pool && crate) {
      pools[pool] ??= { crates: new Set(), files: 0 };
      pools[pool].crates.add(crate);
      pools[pool].files++;
    }
  }
  const poolSummary = {};
  for (const [name, p] of Object.entries(pools)) {
    poolSummary[name] = { crates: [...p.crates].sort(), crateCount: p.crates.size, files: p.files };
  }

  const licenceCleanFiles = Object.entries(byLicence)
    .filter(([lic]) => CLEAN_LICENCES.has(lic))
    .reduce((sum, [, n]) => sum + n, 0);
  const topLemmas = [...lemmaFreq.entries()]
    .sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0]))
    .slice(0, 20);

  // Licence-clean SOURCE files (path, licence, sha256) for LICENSES.csv:
  // the corpus pattern records sources by hash, never their content.
  const headLicence = new Map();
  for (const f of kept) {
    const head = texts.get(f.rel).slice(0, 4000);
    const spdx = head.match(/SPDX-License-Identifier:\s*(\S+)/);
    headLicence.set(f.rel, spdx ? spdx[1] : "tree");
  }
  const sourceFiles = kept
    .filter((f) => CLEAN_LICENCES.has(headLicence.get(f.rel)))
    .map((f) => ({ path: f.rel, licence: headLicence.get(f.rel) === "tree" ? "Apache-2.0" : headLicence.get(f.rel), sha256: f.sha256 }))
    .sort((a, b) => cmpStr(a.path, b.path));

  // Lemma index for the BM25 baseline (E03 shape: name, statement, file):
  // one row per declared/imported name, statement = declaration line.
  const lemmaDocs = new Map();
  for (const f of kept) {
    for (const line of texts.get(f.rel).split("\n")) {
      const dm = line.match(DECLARED_RE);
      if (dm && !["mod", "data", "record", "where"].includes(dm[1]) && !lemmaDocs.has(dm[1])) {
        lemmaDocs.set(dm[1], { name: dm[1], statement: line.trim().slice(0, 300), file: f.rel });
      }
    }
  }
  for (const n of universe) {
    if (!lemmaDocs.has(n)) lemmaDocs.set(n, { name: n, statement: n, file: "" });
  }
  const lemmaIndex = [...lemmaDocs.values()].sort((a, b) => cmpStr(a.name, b.name));

  return {
    root,
    filesTotal: files.length,
    symlinkedAnttSkipped: symlinks,
    excluded,
    filesLicenceClean: licenceCleanFiles,
    byLicence,
    filesWithPairs,
    pairsInvocationLevel: pairs.length,
    pairsDroppedNullGoal,
    pairsDeclarationLevel: declPairKeys.size,
    pairsUniqueGoalLemmas: uniquePairKeys.size,
    distinctLemmas: lemmaFreq.size,
    topLemmas: Object.fromEntries(topLemmas),
    pools: poolSummary,
    sourceFiles,
    lemmaIndex,
    pairs: sortPairs(pairs),
  };
}

/** LICENSES.csv body: header + one row per licence-clean source file. */
export function licensesCsv(sourceFiles) {
  const rows = [...sourceFiles].sort((a, b) => cmpStr(a.path, b.path));
  return "path,licence,sha256\n" + rows.map((r) => `${r.path},${r.licence},${r.sha256}`).join("\n") + "\n";
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inv = inventory(args.root);
  const { pairs, sourceFiles, lemmaIndex, ...summary } = inv;
  if (args.outPath) {
    const body = pairs.map((p) => JSON.stringify(p)).join("\n") + "\n";
    writeFileSync(args.outPath, body);
  }
  if (args.licensesCsvPath) writeFileSync(args.licensesCsvPath, licensesCsv(sourceFiles));
  if (args.lemmaIndexPath) {
    writeFileSync(args.lemmaIndexPath, lemmaIndex.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  if (args.inventoryPath) writeFileSync(args.inventoryPath, JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) main();

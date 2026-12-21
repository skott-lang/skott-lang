#!/usr/bin/env node
// E07-S02 AC5 pin: run the real `skott_audit_proof` tool (E03-S06,
// packages/mcp `auditProof`, built dist) against rt-libs/json and
// pin its EXACT current result so any change fails loudly here
// first. Recorded round 5 (2026-12-21):
//
//   - skott.toml `[audit] trusted` reads ["rt-libs/json/exports"]
//     (machine-readable table; TRUSTED.md prose is never read).
//   - findings: [] — NO cheat kinds, but also no `trusted-boundary`
//     finding. CONFLICT with AC5's verify line ("one
//     trusted-boundary finding for the export crate"): the tool
//     scans masked `.skott`/`.rt` sources for `prove[ds] = False`
//     markers, but this crate's unproved status is Bazel-level
//     (`proved = False` in BUILD.bazel, not a scanned extension)
//     and the natural source form `#[proved=False]` is rejected
//     by the pinned Rattle compiler as an unknown attribute
//     (recorded on r38, round 5). The tool is E03-S06's; fixing
//     the marker model (e.g. scanning BUILD crate args) is theirs.
//     When they do, this script FAILS and must be updated to the
//     new expected output — that failure is the pin working.
//   - clean: false, unchecked: ["weakened-contract"] — E03-S06
//     semantics: clean requires no findings AND nothing unchecked;
//     without a baseline, weakened-contract is unchecked. AC5's
//     "`clean` reflects the allow-list" therefore cannot read as
//     clean:true under current tool semantics either.
//   - With trusted: [] the output is identical (entry deletion is
//     currently a no-op for this crate, because no marker is
//     visible to classify in the first place).
//
// Requires the mcp package built first (`pnpm build` at repo root,
// or `pnpm --filter @skott-lang/mcp build`). Exit 0 iff the output
// matches the pin above exactly.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url)); // rt-libs/json/test
const root = join(here, "..", "..", ".."); // repo root
const dist = join(root, "packages", "mcp", "dist", "index.js");
if (!existsSync(dist)) {
  console.error(`AUDIT FAIL mcp dist not built: ${dist} (run: pnpm build)`);
  process.exit(1);
}
const { auditProof, readSkottTomlTrusted } = await import(dist);

const problems = [];
const check = (label, cond, detail) => {
  console.log(`${cond ? "ok" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) problems.push(label);
};

const trusted = readSkottTomlTrusted(root);
check(
  "trusted table",
  JSON.stringify(trusted) === JSON.stringify(["rt-libs/json/exports"]),
  `trusted=${JSON.stringify(trusted)}`,
);

const EXPECTED = {
  findings: [],
  clean: false,
  unchecked: ["weakened-contract"],
};
const out = auditProof({ paths: ["rt-libs/json"] }, { projectRoot: root });
console.log(`AUDIT ${JSON.stringify(out)}`);
check(
  "pinned output (findings=[], clean=false, unchecked=[weakened-contract])",
  JSON.stringify(out) === JSON.stringify(EXPECTED),
  `got=${JSON.stringify(out)}`,
);

const noTrust = auditProof({ paths: ["rt-libs/json"] }, { projectRoot: root, trusted: [] });
console.log(`AUDIT-NO-TRUSTED-ENTRY ${JSON.stringify(noTrust)}`);
check(
  "trusted:[] identical (known conflict: no visible marker to classify)",
  JSON.stringify(noTrust) === JSON.stringify(EXPECTED),
  `got=${JSON.stringify(noTrust)}`,
);

console.log(
  problems.length === 0
    ? "AUDIT PASS (pinned semantics; AC5 finding-kind conflict recorded in docs/gates/M5-json-core.md)"
    : `AUDIT FAIL (${problems.length}) — if E03-S06 changed the marker model, update this pin and the gate doc together`,
);
process.exit(problems.length === 0 ? 0 : 1);

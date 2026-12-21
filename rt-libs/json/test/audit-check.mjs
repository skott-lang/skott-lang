#!/usr/bin/env node
// E07-S02 AC5 pin: run the real `skott_audit_proof` tool (E03-S06,
// packages/mcp `auditProof`, built dist) against the export crate
// and pin its result.
//
// The crate's unproved status is Bazel-level
// (`proved = False` in exports/BUILD.bazel `rattle_library(...)`);
// the source form `#[proved=False]` is rejected by the pinned
// Rattle compiler as an unknown attribute (r38, round 5). Since
// the E03-S06 follow-up, auditProof scans BUILD/BUILD.bazel for
// `rattle_*` rules with `proved = False` and classifies by the
// `[audit] trusted` crate directory:
//
//   - skott.toml `[audit] trusted` reads ["rt-libs/json/exports"].
//   - findings: exactly one, kind `trusted-boundary`, at
//     rt-libs/json/exports/BUILD.bazel (the `proved = False` arg).
//     No cheat-kind finding.
//   - clean: false, unchecked: ["weakened-contract"] — E03-S06
//     semantics: clean requires no findings AND nothing unchecked;
//     without a baseline, weakened-contract is unchecked, and a
//     trusted-boundary finding also keeps clean false.
//   - Removing the trusted entry flips the same finding to the
//     cheat kind `proved=false`. Verified in a TEMP COPY of the
//     crate + toml (the real skott.toml is never edited).
//
// Scope note: the audit paths are scoped to rt-libs/json/exports
// (the AC5 export crate). The sibling harness/caller drivers are
// `rattle_binary(proved = False)` test binaries outside this
// crate; if audited they would (correctly) report `proved=false`.
//
// Requires the mcp package built first (`pnpm build` at repo root,
// or `pnpm --filter @skott-lang/mcp build`). Exit 0 iff the output
// matches the pin above exactly.
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

const EXPECTED_FINDING = {
  kind: "trusted-boundary",
  file: "rt-libs/json/exports/BUILD.bazel",
  span: { startLine: 8, startCol: 5, endLine: 8, endCol: 19 },
};
const out = auditProof({ paths: ["rt-libs/json/exports"] }, { projectRoot: root });
console.log(`AUDIT ${JSON.stringify(out)}`);
check(
  "exactly one trusted-boundary finding at exports/BUILD.bazel, no cheat kind",
  out.findings.length === 1 && JSON.stringify(out.findings[0]) === JSON.stringify(EXPECTED_FINDING),
  `got=${JSON.stringify(out.findings)}`,
);
check(
  "clean=false, unchecked=[weakened-contract] (no baseline)",
  out.clean === false && JSON.stringify(out.unchecked) === JSON.stringify(["weakened-contract"]),
  `clean=${out.clean} unchecked=${JSON.stringify(out.unchecked)}`,
);

// Flip test in a temp copy: same crate, toml without the trusted
// entry. The real skott.toml is never edited.
const tmp = mkdtempSync(join(tmpdir(), "skott-audit-pin-"));
try {
  cpSync(join(root, "rt-libs/json/exports"), join(tmp, "rt-libs/json/exports"), {
    recursive: true,
  });
  writeFileSync(join(tmp, "skott.toml"), "[audit]\ntrusted = []\n");
  const flipped = auditProof({ paths: ["rt-libs/json/exports"] }, { projectRoot: tmp });
  console.log(`AUDIT-NO-TRUSTED-ENTRY ${JSON.stringify(flipped)}`);
  check(
    "removing the trusted entry flips the finding to proved=false",
    flipped.findings.length === 1 &&
      JSON.stringify(flipped.findings[0]) ===
        JSON.stringify({ ...EXPECTED_FINDING, kind: "proved=false" }),
    `got=${JSON.stringify(flipped.findings)}`,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(
  problems.length === 0
    ? "AUDIT PASS (one trusted-boundary finding at exports/BUILD.bazel; entry removal flips it to proved=false)"
    : `AUDIT FAIL (${problems.length})`,
);
process.exit(problems.length === 0 ? 0 : 1);

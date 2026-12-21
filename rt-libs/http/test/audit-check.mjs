#!/usr/bin/env node
// E09-S02 audit pin: run the real `skott_audit_proof` tool
// (packages/mcp `auditProof`, built dist) against the HTTP core
// crate and pin its result: zero findings. The core carries no
// assume, axiom or proved=False (source or BUILD-level), and no
// entry is added to skott.toml [audit] trusted.
//
// Scope note: the audit paths are scoped to rt-libs/http/core.
// The sibling harness driver is a `rattle_binary(proved = False)`
// test binary outside the shipped core (the rt-libs/json
// harness/caller precedent); if audited it would (correctly)
// report proved=false. The `.skott` check entry under
// core/check is inside the scoped core tree and must stay clean.
//
// Requires the mcp package built first (`pnpm build` at repo
// root). Exit 0 iff the output matches the pin exactly.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url)); // rt-libs/http/test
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
  "trusted table unchanged (json exports only)",
  JSON.stringify(trusted) === JSON.stringify(["rt-libs/json/exports"]),
  `trusted=${JSON.stringify(trusted)}`,
);

const out = auditProof({ paths: ["rt-libs/http/core"] }, { projectRoot: root });
console.log(`AUDIT ${JSON.stringify(out)}`);
check(
  "zero findings in rt-libs/http/core (no assume/axiom/proved=false)",
  Array.isArray(out.findings) && out.findings.length === 0,
  `got=${JSON.stringify(out.findings)}`,
);
check(
  "clean=false, unchecked=[weakened-contract] (no baseline)",
  out.clean === false && JSON.stringify(out.unchecked) === JSON.stringify(["weakened-contract"]),
  `clean=${out.clean} unchecked=${JSON.stringify(out.unchecked)}`,
);

console.log(
  problems.length === 0
    ? "AUDIT PASS (zero findings in rt-libs/http/core)"
    : `AUDIT FAIL (${problems.length})`,
);
process.exit(problems.length === 0 ? 0 : 1);

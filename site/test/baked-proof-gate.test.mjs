// E06-S03: baked-proof stamp gate (AC3/AC4/AC6/AC9). Fixtures are
// temp project roots with a real BakedProof (schema-parsed here), so
// each failure mode is exercised against the production validator.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BakedProofSchema, normaliseSampleText } from "@skott-lang/protocol";
import { runStampGate, validateBakedProofs } from "../src/lib/baked-proof-gate.mjs";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const SHA = "1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea";
const SAMPLE = "pub total fn Twice(x: in u32): u32\n  ensures result == x;\n{\n    *x\n}\n";

function project() {
  const root = mkdtempSync(join(tmpdir(), "skott-gate-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "skott-lang", version: "0.1.0" }),
  );
  writeFileSync(
    join(root, "skott.toml"),
    `[language]\nedition = "0.1"\n\n[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${SHA}"\n`,
  );
  mkdirSync(join(root, "site/src/data/samples"), { recursive: true });
  writeFileSync(join(root, "site/src/data/samples/twice.skott"), SAMPLE);
  return root;
}

function writeProof(root, id = "twice", mutate = {}) {
  const rt = "pub fn twice(x: &u32) -> u32\n    ensures { result = x.now }\n{\n    *x\n}\n";
  mkdirSync(join(root, "proofs"), { recursive: true });
  writeFileSync(join(root, `proofs/${id}.rt`), rt);
  const proof = BakedProofSchema.parse({
    schemaVersion: 1,
    id,
    source: `site/src/data/samples/${id}.skott`,
    sourceSha256: createHash("sha256").update(normaliseSampleText(SAMPLE)).digest("hex"),
    generatedSha256: createHash("sha256").update(rt).digest("hex"),
    generatedPath: `proofs/${id}.rt`,
    check: { mode: "proved", exit: 0 },
    diagnostics: [],
    audit: { clean: true, findings: [] },
    ticks: [
      { id: "l1", kind: "ensures", line: 2, statement: "ensures result == x;", status: "proved" },
    ],
    stamp: {
      compilerRev: REV,
      compilerSha256: SHA,
      skottVersion: "0.1.0",
      edition: "0.1",
      date: "2026-12-21",
      hostKernel: "5.15.0-208-generic",
    },
    ...mutate,
  });
  writeFileSync(join(root, `proofs/${id}.json`), `${JSON.stringify(proof, null, 2)}\n`);
  return proof;
}

test("AC3/AC6: a valid proof passes production validation", () => {
  const root = project();
  writeProof(root);
  const res = validateBakedProofs(root);
  assert.equal(res.ok, true, JSON.stringify(res.problems));
});

test('AC6: missing proof fails with reason "missing" naming the sample; dev downgrades to a warning (AC4)', () => {
  const root = project();
  const prod = validateBakedProofs(root);
  assert.equal(prod.ok, false);
  assert.ok(prod.problems.some((p) => p.sample === "twice" && p.reason === "missing"));
  const dev = validateBakedProofs(root, { mode: "dev" });
  assert.equal(dev.ok, true);
  assert.ok(dev.warnings.some((p) => p.reason === "missing"));
  assert.doesNotThrow(() => runStampGate(root, { dev: true, log: { warn: () => {} } }));
});

test("AC3: stale stamp fields fail naming sample and field", () => {
  const root = project();
  writeProof(root, "twice", {
    stamp: {
      compilerRev: "a".repeat(40),
      compilerSha256: SHA,
      skottVersion: "0.1.0",
      edition: "0.1",
      date: "2026-12-21",
      hostKernel: "5.15.0-208-generic",
    },
  });
  const res = validateBakedProofs(root);
  assert.equal(res.ok, false);
  const hit = res.problems.find((p) => p.sample === "twice" && p.reason === "stale-stamp");
  assert.ok(hit && /compilerRev/.test(hit.detail), JSON.stringify(res.problems));
  assert.throws(() => runStampGate(root), /sample "twice": stale-stamp \(field compilerRev/);
});

test('AC6: source edited after bake fails with reason "source-changed"', () => {
  const root = project();
  writeProof(root);
  writeFileSync(join(root, "site/src/data/samples/twice.skott"), SAMPLE.replace("*x", "*x + 1"));
  const res = validateBakedProofs(root);
  assert.ok(
    res.problems.some((p) => p.sample === "twice" && p.reason === "source-changed"),
    JSON.stringify(res.problems),
  );
});

test('AC6: an orphan proofs/*.json (no sample) fails with reason "orphan"', () => {
  const root = project();
  writeProof(root);
  writeFileSync(join(root, "proofs/ghost.json"), '{"not":"a proof"}\n');
  const res = validateBakedProofs(root);
  assert.ok(
    res.problems.some((p) => p.sample === "ghost" && p.reason === "orphan"),
    JSON.stringify(res.problems),
  );
});

test('AC6: a bake= fence without a proof fails with reason "missing" for the fence id', () => {
  const root = project();
  writeProof(root);
  mkdirSync(join(root, "site/src/content/docs"), { recursive: true });
  writeFileSync(
    join(root, "site/src/content/docs/x.md"),
    "# X\n\n```skott bake=doc-only\nfn f()\n```\n",
  );
  const res = validateBakedProofs(root);
  assert.ok(
    res.problems.some((p) => p.sample === "doc-only" && p.reason === "missing"),
    JSON.stringify(res.problems),
  );
});

test("AC9: the fixture project needs no TOML library (gate parses skott.toml via protocol)", () => {
  const sitePkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const names = Object.keys({ ...sitePkg.dependencies, ...sitePkg.devDependencies });
  assert.ok(!names.some((n) => /toml/i.test(n)), `no toml dep: ${names.join(",")}`);
});

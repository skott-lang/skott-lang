// Regenerate the frozen protocol-v1 snapshots (E02-S11).
//
// Run after `pnpm --filter @skott-lang/protocol build`:
//   node packages/protocol/scripts/gen-snapshots.mjs
//
// A schema change is only accepted together with: regenerated files
// here, a SCHEMA_VERSION bump in src/index.ts, an updated
// manifest.json (this script writes its hashes + version), and a
// CHANGELOG.md entry naming the schema. `snapshots.test.ts` fails
// until all four line up. There is no JSON Schema validator in
// protocol's dependency set, so examples are proved with the zod
// schemas themselves (in the test), not with a second validator.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BakedProofSchema,
  CliEventSchema,
  CliResultSchema,
  DiagnosticSchema,
  SCHEMA_VERSION,
  SkottTomlSchema,
  SourceMapV1Schema,
  z,
} from "../dist/index.js";

export function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(stable(value), null, 2) + "\n";
}

export const FROZEN_SCHEMAS = [
  ["BakedProof", BakedProofSchema],
  ["Diagnostic", DiagnosticSchema],
  ["SourceMapV1", SourceMapV1Schema],
  ["SkottToml", SkottTomlSchema],
  ["CliEvent", CliEventSchema],
  ["CliResult", CliResultSchema],
];

export const EXAMPLES = {
  BakedProof: {
    schemaVersion: 1,
    id: "twice",
    source: "site/src/data/samples/twice.skott",
    sourceSha256: "a".repeat(64),
    generatedSha256: "b".repeat(64),
    generatedPath: "proofs/twice.rt",
    check: { mode: "proved", exit: 0 },
    diagnostics: [],
    audit: { clean: true, findings: [] },
    ticks: [
      {
        id: "link-1",
        kind: "requires",
        line: 2,
        statement: "requires now(x) < 128;",
        status: "proved",
      },
    ],
    stamp: {
      compilerRev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
      compilerSha256: "1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea",
      skottVersion: "0.1.0",
      edition: "0.1",
      date: "2026-12-21",
      hostKernel: "5.15.0-208-generic",
    },
  },
  Diagnostic: {
    schemaVersion: 1,
    id: "diag-example-1",
    severity: "error",
    phase: "proof",
    code: "RATTLE-PARSE",
    message: "expected expression",
    file: "src/main.skott",
    span: { startLine: 3, startCol: 5, endLine: 3, endCol: 9 },
    origin: "skott",
    rt: {
      file: "src/main.rt",
      span: { startLine: 7, startCol: 2, endLine: 7, endCol: 6 },
      snippet: "x +",
    },
    hint: "check the expression syntax",
    raw: "error: expected expression",
    compiler: {
      repo: "https://github.com/anthropics/rattle",
      rev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
    },
  },
  SourceMapV1: {
    schemaVersion: 1,
    version: 1,
    kind: "skott-rt",
    source: "src/main.skott",
    generated: "src/main.rt",
    sourceSha256: "a".repeat(64),
    generatedSha256: "b".repeat(64),
    segments: [
      {
        genLine: 1,
        genCol: 1,
        genEndLine: 1,
        genEndCol: 10,
        srcLine: 1,
        srcCol: 1,
        srcEndLine: 1,
        srcEndCol: 10,
        name: "main",
      },
    ],
    contractLinks: [
      {
        id: "ensures-1",
        kind: "ensures",
        srcSpan: { startLine: 2, startCol: 3, endLine: 2, endCol: 20 },
        genSpan: { startLine: 2, startCol: 3, endLine: 2, endCol: 20 },
      },
    ],
  },
  SkottToml: {
    schemaVersion: 1,
    project: { name: "example", sources: ["src"], out: ".skott/out" },
    language: { edition: "0.1" },
    compiler: {
      repo: "https://github.com/anthropics/rattle",
      rev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
      sha256: "1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea",
    },
    remote: {
      host: "skott@192.168.1.40",
      runHost: "skott@192.168.1.141",
      dir: "/data/skott-run",
      cpuset: "0-23",
    },
    policy: { allowWriteOutsideProject: false, network: "off" },
    audit: { trusted: ["rt-libs/json/exports"] },
    escalation: { allow: false },
  },
  // CliEvent is a loose object (per-event payloads vary); the example
  // carries schemaVersion as an extra key a strict reader may check.
  CliEvent: {
    schemaVersion: 1,
    event: "diagnostic",
    command: "check",
    diagnostic: {
      schemaVersion: 1,
      id: "diag-example-1",
      severity: "error",
      phase: "proof",
      code: "RATTLE-PARSE",
      message: "expected expression",
      file: "src/main.skott",
      span: { startLine: 3, startCol: 5, endLine: 3, endCol: 9 },
      origin: "skott",
      raw: "error: expected expression",
      compiler: {
        repo: "https://github.com/anthropics/rattle",
        rev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
      },
    },
  },
  CliResult: {
    schemaVersion: 1,
    command: "check",
    exit: 1,
    ok: false,
    meaning: "proof failed",
  },
};

function slug(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function main() {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "snapshots");
  const manifest = { schemaVersion: SCHEMA_VERSION, schemas: {} };
  for (const [name, schema] of FROZEN_SCHEMAS) {
    const base = slug(name);
    const schemaText = canonicalJson(z.toJSONSchema(schema));
    const exampleText = canonicalJson(EXAMPLES[name]);
    writeFileSync(join(dir, `${base}.schema.json`), schemaText);
    writeFileSync(join(dir, `${base}.example.json`), exampleText);
    manifest.schemas[name] = {
      schema: `${base}.schema.json`,
      example: `${base}.example.json`,
      sha256: createHash("sha256").update(schemaText).digest("hex"),
    };
  }
  writeFileSync(join(dir, "manifest.json"), canonicalJson(manifest));
}

if (import.meta.url === `file://${process.argv[1]}`) main();

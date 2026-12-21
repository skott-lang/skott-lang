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
  AuditRecordSchema,
  BakedProofSchema,
  CliEventSchema,
  CliResultSchema,
  CommandNameSchema,
  DiagnosticSchema,
  ErrorObjectSchema,
  JobSchema,
  JobSpecSchema,
  McpHandshakeSchema,
  PolicyDecisionSchema,
  RemoteEventSchema,
  SCHEMA_VERSION,
  SkottTomlSchema,
  SourceMapV1Schema,
  TOOL_DESCRIPTIONS,
  TOOL_SCHEMAS,
  UnsupportedConstructSchema,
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
  // E03-S08 AC5 freeze (first freeze of these schemas at v1; the
  // five above are unchanged).
  ["Job", JobSchema],
  ["JobSpec", JobSpecSchema],
  ["RemoteEvent", RemoteEventSchema],
  ["PolicyDecision", PolicyDecisionSchema],
  ["AuditRecord", AuditRecordSchema],
  ["CommandName", CommandNameSchema],
  ["ErrorObject", ErrorObjectSchema],
  ["McpHandshake", McpHandshakeSchema],
  ["UnsupportedConstruct", UnsupportedConstructSchema],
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
  Job: {
    schemaVersion: 1,
    id: "job-example-1",
    kind: "check",
    state: "succeeded",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    endedAt: "2026-01-01T00:00:02.000Z",
    host: "r38",
    progress: { seq: 1, phase: "done", lastLine: "exit 0" },
    result: { exit: 0, diagnostics: [], artifacts: [] },
    logPath: ".skott/jobs/job-example-1/log.ndjson",
  },
  JobSpec: {
    command: "check",
    args: ["main.skott"],
    jobId: "job-example-1",
    sessionId: "session-example-1",
    mode: "both",
  },
  RemoteEvent: {
    seq: 1,
    ts: "2026-01-01T00:00:01.000Z",
    kind: "progress",
    jobId: "job-example-1",
    sessionId: "session-example-1",
    phase: "running",
    lastLine: "compiling",
  },
  PolicyDecision: {
    allow: true,
    exit: 0,
    tier: "read",
    command: "check",
  },
  AuditRecord: {
    schemaVersion: 1,
    ts: "2026-01-01T00:00:00.000Z",
    actor: "mcp",
    command: "check",
    argvHash: "a".repeat(64),
    tier: "code-execution",
    decision: "allow",
    userConfirmed: false,
    host: "r38",
  },
  CommandName: "check",
  ErrorObject: {
    code: "POLICY_DENIED",
    message: "policy refused",
    retryable: false,
    tier: "code-execution",
  },
  McpHandshake: {
    skottVersion: "0.1.0",
    schemaVersion: 1,
    compilerRev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
    edition: "0.1",
    capabilities: { tools: { listChanged: true } },
  },
  UnsupportedConstruct: {
    file: "src/input.ts",
    line: 3,
    col: 5,
    endLine: 3,
    endCol: 12,
    construct: "enum",
    reason: "TS enum has no skott equivalent",
    code: "TR-UNSUPPORTED",
  },
};

function slug(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function main() {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "snapshots");
  const manifest = { schemaVersion: SCHEMA_VERSION, schemas: {}, tools: {} };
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
  // E03-S08 AC5: freeze all 9 MCP tool schemas under tools/. The
  // wire shape mirrors tools/list entries ({name, description,
  // inputSchema, outputSchema}); schemas are the SDK's draft-07
  // rendering of the protocol zod schemas. skott_translate is
  // frozen here but stays unlisted on the server until E08.
  for (const name of Object.keys(TOOL_SCHEMAS).sort()) {
    const entry = TOOL_SCHEMAS[name];
    const tool = {
      name,
      description: TOOL_DESCRIPTIONS[name],
      inputSchema: z.toJSONSchema(entry.input, { target: "draft-07" }),
      outputSchema: z.toJSONSchema(entry.output, { target: "draft-07" }),
      // SDK tools/list decoration (verified against the live
      // server in the mcp package tests): frozen so the snapshot
      // equals what clients see.
      execution: { taskSupport: "forbidden" },
    };
    const toolText = canonicalJson(tool);
    writeFileSync(join(dir, "tools", `${name}.json`), toolText);
    manifest.tools[name] = {
      file: `tools/${name}.json`,
      sha256: createHash("sha256").update(toolText).digest("hex"),
    };
  }
  writeFileSync(join(dir, "manifest.json"), canonicalJson(manifest));
}

if (import.meta.url === `file://${process.argv[1]}`) main();

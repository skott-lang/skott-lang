// E02-S11: freeze protocol v1 snapshots.
//
// AC1: snapshots/ holds JSON Schema (generated with zod
// `z.toJSONSchema`) plus example instances for Diagnostic,
// SourceMapV1, SkottToml, CliEvent and CliResult, each example
// carrying schemaVersion: 1. No JSON Schema validator is a declared
// protocol dependency, so examples are proved with the zod schemas
// themselves (ajv exists only transitively in the workspace).
// AC2: an edit to any frozen schema fails here until the snapshot
// is regenerated, SCHEMA_VERSION is bumped, the manifest hash is
// updated and CHANGELOG.md names the schema (git-free check via
// snapshots/manifest.json). Regenerate with
// `node packages/protocol/scripts/gen-snapshots.mjs` after a build.
// AC3: SkottToml is strict; unknown keys fail naming the key.
// AC4 (protocol side): CliResult exit is 0-4; the live NDJSON parse
// of failing/passing `skott check --json` is in packages/cli tests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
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
  SKOTT_TOOL_NAMES,
  SkottTomlSchema,
  SourceMapV1Schema,
  TOOL_DESCRIPTIONS,
  TOOL_SCHEMAS,
  UnsupportedConstructSchema,
  parseSkottToml,
  z,
} from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const snapshotsDir = join(here, "..", "snapshots");
const repoRoot = join(here, "..", "..", "..");

// Independent literal pin (cf. bench-snapshot.test): a deliberate
// version bump updates SCHEMA_VERSION, this literal, the snapshots,
// the manifest and CHANGELOG.md together.
const EXPECTED_SCHEMA_VERSION = 1;

const FROZEN: ReadonlyArray<readonly [string, z.ZodType]> = [
  ["BakedProof", BakedProofSchema],
  ["Diagnostic", DiagnosticSchema],
  ["SourceMapV1", SourceMapV1Schema],
  ["SkottToml", SkottTomlSchema],
  ["CliEvent", CliEventSchema],
  ["CliResult", CliResultSchema],
  // E03-S08 AC5 freeze additions.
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

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stable((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function canonical(value: unknown): string {
  return JSON.stringify(stable(value), null, 2) + "\n";
}

interface ManifestEntry {
  schema?: string;
  example?: string;
  file?: string;
  sha256: string;
}
interface Manifest {
  schemaVersion: number;
  schemas: Record<string, ManifestEntry>;
  tools: Record<string, ManifestEntry>;
}

function loadManifest(): Manifest {
  return JSON.parse(readFileSync(join(snapshotsDir, "manifest.json"), "utf8")) as Manifest;
}

test("AC1+AC5: snapshots/ holds exactly the frozen schema+example pairs, a manifest, and tools/*.json for all 9 tools", () => {
  const expectedFiles = [
    "manifest.json",
    "tools",
    ...FROZEN.flatMap(([name]) => {
      const base = name
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
        .toLowerCase();
      return [`${base}.schema.json`, `${base}.example.json`];
    }),
  ].sort();
  assert.deepEqual(readdirSync(snapshotsDir).sort(), expectedFiles);
  assert.deepEqual(
    readdirSync(join(snapshotsDir, "tools")).sort(),
    SKOTT_TOOL_NAMES.map((n) => `${n}.json`).sort(),
    "tools/ holds exactly the 9 frozen tool schemas (incl. unlisted skott_translate)",
  );
  const manifest = loadManifest();
  assert.deepEqual(Object.keys(manifest.schemas).sort(), FROZEN.map(([n]) => n).sort());
  assert.deepEqual(Object.keys(manifest.tools).sort(), [...SKOTT_TOOL_NAMES].sort());
});

test("AC1/AC2: generated JSON Schema byte-matches (canonically) each snapshot, its manifest hash and version; examples parse and carry schemaVersion 1; CHANGELOG names each schema", () => {
  assert.equal(SCHEMA_VERSION, EXPECTED_SCHEMA_VERSION, "SCHEMA_VERSION literal pin");
  const manifest = loadManifest();
  assert.equal(
    manifest.schemaVersion,
    SCHEMA_VERSION,
    "manifest version must equal SCHEMA_VERSION (bump both together)",
  );
  const changelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /protocol-v1/, "CHANGELOG has the protocol-v1 entry");
  for (const [name, schema] of FROZEN) {
    const entry = manifest.schemas[name];
    assert.ok(entry !== undefined, `manifest entry for ${name}`);
    assert.ok(
      entry.schema !== undefined && entry.example !== undefined,
      `manifest files for ${name}`,
    );
    const schemaText = readFileSync(join(snapshotsDir, entry.schema), "utf8");
    const generated = canonical(z.toJSONSchema(schema));
    assert.equal(
      canonical(JSON.parse(schemaText) as unknown),
      generated,
      `${name} schema changed: regenerate snapshots, bump SCHEMA_VERSION, update manifest hashes and CHANGELOG.md (see gen-snapshots.mjs)`,
    );
    assert.equal(
      createHash("sha256").update(schemaText).digest("hex"),
      entry.sha256,
      `${name} snapshot hash drifted from manifest.json`,
    );
    const example = JSON.parse(readFileSync(join(snapshotsDir, entry.example), "utf8")) as unknown;
    // Schemas carrying schemaVersion require it to be 1; schemas
    // without the field (CommandName enum, JobSpec, ...) must not
    // (strict objects would reject it).
    if (
      example !== null &&
      typeof example === "object" &&
      "schemaVersion" in (example as Record<string, unknown>)
    ) {
      assert.equal(
        (example as Record<string, unknown>).schemaVersion,
        1,
        `${name} example carries schemaVersion: 1`,
      );
    }
    const parsed = schema.safeParse(example);
    assert.ok(
      parsed.success,
      `${name} example parses with its zod schema: ${parsed.error?.message}`,
    );
    assert.ok(changelog.includes(name), `CHANGELOG.md names ${name}`);
  }
  // E03-S08 AC5 tools: each tools/<name>.json canonically equals
  // the draft-07 rendering of its protocol schema pair, its
  // manifest hash matches, and CHANGELOG names the tool.
  for (const toolName of SKOTT_TOOL_NAMES) {
    const entry = manifest.tools[toolName];
    assert.ok(entry !== undefined, `manifest tool entry for ${toolName}`);
    assert.ok(entry.file !== undefined, `manifest tool file for ${toolName}`);
    const toolText = readFileSync(join(snapshotsDir, entry.file), "utf8");
    const parsedTool = JSON.parse(toolText) as {
      name?: string;
      description?: string;
      inputSchema?: unknown;
      outputSchema?: unknown;
    };
    const pair = TOOL_SCHEMAS[toolName];
    const expected = {
      name: toolName,
      description: TOOL_DESCRIPTIONS[toolName],
      inputSchema: z.toJSONSchema(pair.input, { target: "draft-07" }),
      outputSchema: z.toJSONSchema(pair.output, { target: "draft-07" }),
      execution: { taskSupport: "forbidden" },
    };
    assert.equal(
      canonical(parsedTool),
      canonical(expected),
      `${toolName} tool schema changed: regenerate snapshots/tools and update the manifest (and bump SCHEMA_VERSION if a frozen input/output field changed)`,
    );
    assert.equal(
      createHash("sha256").update(toolText).digest("hex"),
      entry.sha256,
      `${toolName} snapshot hash drifted from manifest.json`,
    );
    assert.ok(changelog.includes(toolName), `CHANGELOG.md names ${toolName}`);
  }
});

test("AC2: the comparison detects a mutated field and a wrong manifest hash (mutation sensitivity, no files touched)", () => {
  const manifest = loadManifest();
  const entry = manifest.schemas.Diagnostic!;
  const snapshot = JSON.parse(readFileSync(join(snapshotsDir, entry.schema), "utf8")) as {
    properties: Record<string, unknown>;
  };
  const mutated = structuredClone(snapshot);
  mutated.properties.brandNewField = { type: "string" };
  assert.notEqual(
    canonical(mutated),
    canonical(snapshot),
    "adding a field must change the canonical form the test compares",
  );
  const wrongHash = createHash("sha256").update(canonical(mutated)).digest("hex");
  assert.notEqual(wrongHash, entry.sha256, "a mutated schema must not match the manifest hash");
});

test("AC5: a mutated tool schema or E03-S06 baseline/state field is detected (diff without a tool-snapshot regen fails)", () => {
  const manifest = loadManifest();
  const entry = manifest.tools.skott_audit_proof!;
  const snapshot = JSON.parse(readFileSync(join(snapshotsDir, entry.file!), "utf8")) as {
    inputSchema: { properties: Record<string, unknown> };
  };
  assert.ok(
    "baseline" in snapshot.inputSchema.properties,
    "skott_audit_proof baseline input is frozen (E03-S06)",
  );
  const pending = JSON.parse(
    readFileSync(join(snapshotsDir, manifest.tools.skott_pending_proofs!.file!), "utf8"),
  ) as { outputSchema: { properties: Record<string, unknown> } };
  assert.ok(
    "state" in pending.outputSchema.properties,
    "skott_pending_proofs state addition is frozen (E03-S06)",
  );
  const mutated = structuredClone(snapshot);
  delete mutated.inputSchema.properties.baseline;
  assert.notEqual(
    canonical(mutated),
    canonical(snapshot),
    "dropping baseline must change the compared form",
  );
  assert.notEqual(createHash("sha256").update(canonical(mutated)).digest("hex"), entry.sha256);
});

test("AC3: SkottToml is strict — unknown top-level and nested keys fail naming the key; [remote] runHost/cpuset and [audit] trusted are accepted", () => {
  const base = {
    language: { edition: "0.1" },
    remote: { host: "skott@192.168.1.40", runHost: "skott@192.168.1.141", cpuset: "0-23" },
    audit: { trusted: ["rt-libs/json/exports"] },
  };
  assert.ok(SkottTomlSchema.safeParse(base).success, "runHost/cpuset/trusted accepted");

  // strictObject reports unrecognized keys in `issue.keys` with the
  // PARENT path; both shapes name the offending key.
  const namesKey = (
    issues: readonly { code: string; path: PropertyKey[] }[],
    dotted: string,
  ): boolean =>
    issues.some((i) => {
      const keys = i.code === "unrecognized_keys" ? ((i as { keys?: string[] }).keys ?? []) : [];
      return [...i.path.map(String), ...keys].join(".") === dotted;
    });
  const topUnknown = SkottTomlSchema.safeParse({ ...base, bogus: 1 });
  assert.equal(topUnknown.success, false, "unknown top-level key rejected (strict)");
  if (!topUnknown.success) {
    assert.ok(
      namesKey(topUnknown.error.issues, "bogus"),
      `error names the key: ${topUnknown.error.message}`,
    );
  }
  const nestedUnknown = SkottTomlSchema.safeParse({
    remote: { runHost: "r141", bogusKey: true },
  });
  assert.equal(nestedUnknown.success, false, "unknown nested key rejected (strict)");
  if (!nestedUnknown.success) {
    assert.ok(
      namesKey(nestedUnknown.error.issues, "remote.bogusKey"),
      `error names the key: ${nestedUnknown.error.message}`,
    );
  }
  assert.equal(
    SkottTomlSchema.safeParse({ remote: { cpuset: "bogus;rm" } }).success,
    false,
    "invalid cpuset rejected",
  );
  // Text path (parseSkottToml): the thrown SyntaxError names the key.
  assert.throws(() => parseSkottToml('[remote]\nrunHost = "r141"\nbogusKey = true\n'), /bogusKey/);
  assert.throws(() => parseSkottToml("[audit]\ntrusted = 42\n"), /audit\.trusted/);
  assert.throws(() => parseSkottToml('[audit]\ntrusted = ["x", 42]\n'), /audit\.trusted/);
  assert.throws(() => parseSkottToml("[escalation]\nallow = maybe\n"), /allow/);
  assert.throws(
    () => parseSkottToml('[remote]\nhost = "a"\nhost = "b"\n'),
    /duplicate key "remote\.host"/,
  );
  const parsedText = parseSkottToml(
    '[remote]\nrunHost = "skott@192.168.1.141"\ncpuset = "0-23"\n[audit]\ntrusted = [\n  "src/boundary",\n]\n',
  );
  assert.equal(parsedText.remote?.runHost, "skott@192.168.1.141");
  assert.equal(parsedText.remote?.cpuset, "0-23");
  assert.deepEqual(parsedText.audit?.trusted, ["src/boundary"]);
});

test("AC3 census: every skott.toml in the repo and the cli init template parse under the strict schema", () => {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", "dist", ".git", ".internal", ".skott"].includes(name)) continue;
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (name === "skott.toml") found.push(abs);
    }
  };
  walk(repoRoot);
  assert.ok(found.length >= 1, "census found at least the root skott.toml");
  for (const file of found) {
    const parsed = parseSkottToml(readFileSync(file, "utf8"));
    assert.ok(parsed.compiler !== undefined, `${file} carries the compiler pin`);
  }
  // The `skott init` template (packages/cli/src/init.ts INIT_TOML):
  // extract the template literal and the pin values it interpolates.
  const initSrc = readFileSync(join(repoRoot, "packages/cli/src/init.ts"), "utf8");
  const pinField = (key: string): string => {
    const m = new RegExp(`${key}: "([^"]*)"`).exec(initSrc);
    assert.ok(m !== null, `init template pin field ${key}`);
    return m[1] ?? "";
  };
  const edition = /SUPPORTED_EDITION\s*=\s*"([^"]*)"/.exec(
    readFileSync(join(repoRoot, "packages/transpiler/src/index.ts"), "utf8"),
  )?.[1];
  assert.ok(edition !== undefined, "transpiler SUPPORTED_EDITION literal found");
  const tmpl = /export const INIT_TOML = `([\s\S]*?)`;\n/.exec(initSrc);
  assert.ok(tmpl !== null, "INIT_TOML template found in packages/cli/src/init.ts");
  const initToml = (tmpl[1] ?? "")
    .replaceAll("${SUPPORTED_EDITION}", edition)
    .replaceAll("${DEFAULT_COMPILER_PIN.repo}", pinField("repo"))
    .replaceAll("${DEFAULT_COMPILER_PIN.rev}", pinField("rev"))
    .replaceAll("${DEFAULT_COMPILER_PIN.sha256}", pinField("sha256"));
  assert.ok(!initToml.includes("${"), "all init template interpolations substituted");
  const parsedInit = parseSkottToml(initToml);
  assert.equal(parsedInit.language?.edition, edition);
  assert.equal(parsedInit.compiler?.rev, pinField("rev"));
});

test("AC4 (protocol side): CliResult exit is exactly 0-4; CliEvent requires an event name", () => {
  for (const exit of [0, 1, 2, 3, 4]) {
    assert.ok(
      CliResultSchema.safeParse({
        schemaVersion: 1,
        command: "check",
        exit,
        ok: exit === 0,
        meaning: "m",
      }).success,
      `exit ${exit} accepted`,
    );
  }
  assert.equal(
    CliResultSchema.safeParse({
      schemaVersion: 1,
      command: "check",
      exit: 5,
      ok: false,
      meaning: "m",
    }).success,
    false,
    "exit 5 rejected",
  );
  assert.equal(CliEventSchema.safeParse({ event: "diagnostic" }).success, true);
  assert.equal(CliEventSchema.safeParse({ command: "check" }).success, false);
  assert.ok(existsSync(snapshotsDir), "snapshots dir exists");
});

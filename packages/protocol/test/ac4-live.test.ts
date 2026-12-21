// E02-S11 AC4 (live capture): every NDJSON line emitted by a real
// `skott check --json --mode proved` run on r38 parses against the
// frozen JSON Schemas (snapshots/cli-event.schema.json and
// snapshots/cli-result.schema.json, via ajv) AND against the zod
// schemas. The final line carries exit 0 for the passing corpus
// program (corpus/contracts/c01_now_twice) and exit 1 for its
// failing twin (corpus/failing/skott-c01-proof-twice applied).
// Captures: test/fixtures/ac4-live-{pass,fail}.ndjson — verbatim
// stdout of the r38 runs recorded in docs/gates/E02-S11-protocol.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { CliEventSchema, CliResultSchema } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const snapshotsDir = join(here, "..", "snapshots");

const ajv = new Ajv2020({ strict: false });
const validateEvent = ajv.compile(
  JSON.parse(readFileSync(join(snapshotsDir, "cli-event.schema.json"), "utf8")) as object,
);
const validateResult = ajv.compile(
  JSON.parse(readFileSync(join(snapshotsDir, "cli-result.schema.json"), "utf8")) as object,
);

function loadNdjson(name: string): Array<Record<string, unknown>> {
  const text = readFileSync(join(here, "fixtures", name), "utf8");
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  assert.ok(lines.length >= 2, `${name}: at least one event + final object`);
  return lines.map((l) => JSON.parse(l) as Record<string, unknown>);
}

function assertParsesEverywhere(lines: Array<Record<string, unknown>>, label: string): void {
  for (const [i, line] of lines.slice(0, -1).entries()) {
    assert.ok(
      validateEvent(line),
      `${label} line ${i}: CliEvent JSON Schema: ${ajv.errorsText(validateEvent.errors)}`,
    );
    CliEventSchema.parse(line);
  }
  const final = lines[lines.length - 1]!;
  assert.ok(
    validateResult(final),
    `${label} final: CliResult JSON Schema: ${ajv.errorsText(validateResult.errors)}`,
  );
  CliResultSchema.parse(final);
}

test("AC4 live: passing proved check (c01_now_twice) — every line parses, final exit 0", () => {
  const lines = loadNdjson("ac4-live-pass.ndjson");
  assertParsesEverywhere(lines, "pass");
  const final = lines[lines.length - 1]!;
  assert.equal(final.command, "check");
  assert.equal(final.exit, 0);
  assert.equal(final.ok, true);
});

test("AC4 live: failing twin (skott-c01-proof-twice) — every line parses, final exit 1, proof diagnostics present", () => {
  const lines = loadNdjson("ac4-live-fail.ndjson");
  assertParsesEverywhere(lines, "fail");
  const final = lines[lines.length - 1]!;
  assert.equal(final.command, "check");
  assert.equal(final.exit, 1);
  assert.equal(final.ok, false);
  const diagnostics = lines.filter((l) => l.event === "diagnostic");
  assert.ok(diagnostics.length >= 1, "failing run carries diagnostic events");
  for (const d of diagnostics) {
    const diag = d.diagnostic as { code?: unknown };
    assert.equal(diag.code, "RATTLE-PROOF-OBLIGATION");
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { PACKAGE_NAME, SCHEMA_VERSION, transpile, SUPPORTED_EDITION } from "../src/index.ts";
import {
  SCHEMA_VERSION as PROTOCOL_VERSION,
  DiagnosticSchema,
  SourceMapV1Schema,
} from "../../protocol/src/index.ts";
import { transpileToFiles } from "../src/cli.ts";
import { ParseError } from "../src/parser.ts";

test("package name", () => assert.equal(PACKAGE_NAME, "@skott-lang/transpiler"));
test("local SCHEMA_VERSION equals protocol", () => assert.equal(SCHEMA_VERSION, PROTOCOL_VERSION));

const OPTS = { file: "samples/x.skott", edition: SUPPORTED_EDITION } as const;

test("api: transpile returns {rt, map, diagnostics, coverage} for valid input", () => {
  const out = transpile("fn main(): i64 { 42 }", OPTS);
  assert.match(out.rt, /fn main\(\) -> i64/);
  const parsedMap = SourceMapV1Schema.parse(out.map);
  assert.equal(parsedMap.version, 1);
  assert.equal(parsedMap.schemaVersion, 1);
  assert.equal(parsedMap.kind, "skott-rt");
  assert.equal(parsedMap.source, "samples/x.skott");
  assert.equal(parsedMap.generated, "samples/x.rt");
  assert.ok(parsedMap.segments.length > 0);
  for (const d of out.diagnostics) DiagnosticSchema.parse(d);
  assert.deepEqual(out.diagnostics, []);
  assert.equal(out.coverage.constructs["fn"], 1);
});

test("api: invalid input fails closed with a typed ParseError, no partial rt", () => {
  assert.throws(() => transpile("fn main() { let x = ; }", OPTS), ParseError);
  assert.throws(() => transpile("hello world", OPTS), ParseError);
});

test("api: empty file or edition is rejected at the boundary", () => {
  assert.throws(
    () => transpile("fn main() {}", { file: "  ", edition: SUPPORTED_EDITION }),
    /opts\.file/,
  );
  assert.throws(() => transpile("fn main() {}", { file: "x.skott", edition: "" }), /opts\.edition/);
});

test("api: non-string src is rejected at the boundary", () => {
  assert.throws(
    () => transpile(42 as unknown as string, OPTS),
    (err: unknown) => err instanceof TypeError && /src must be a string/.test(err.message),
  );
});

test("cli helper: transpileToFiles emits rt + parseable map json", () => {
  const { code, mapJson } = transpileToFiles("fn main(): i64 { 42 }", "x.skott");
  assert.match(code, /fn main\(\) -> i64/);
  const map = SourceMapV1Schema.parse(JSON.parse(mapJson) as unknown);
  assert.equal(map.version, 1);
  assert.equal(map.source, "x.skott");
  assert.equal(map.generated, "x.rt");
});

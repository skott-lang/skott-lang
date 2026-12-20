import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFiles } from "./check-deps.ts";
import type { SourceFileEntry } from "./check-deps.ts";

const file = (pkg: string, source: string): SourceFileEntry => ({
  file: `packages/${pkg}/src/index.ts`,
  source,
});

test("protocol -> transpiler runtime import is forbidden and named", () => {
  const violations = checkFiles([
    file("protocol", 'import { transpile } from "@skott-lang/transpiler";\n'),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /protocol -> transpiler/);
});

test("transpiler -> protocol as import type is allowed", () => {
  const violations = checkFiles([
    file("transpiler", 'import type { Diagnostic } from "@skott-lang/protocol";\n'),
  ]);
  assert.deepEqual(violations, []);
});

test("transpiler -> protocol with every specifier type-marked is allowed", () => {
  const violations = checkFiles([
    file("transpiler", 'import { type Diagnostic } from "@skott-lang/protocol";\n'),
  ]);
  assert.deepEqual(violations, []);
});

test("transpiler -> protocol runtime import fails", () => {
  const violations = checkFiles([
    file("transpiler", 'import { SCHEMA_VERSION } from "@skott-lang/protocol";\n'),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /transpiler -> protocol must be type-only/);
});

test("transpiler -> protocol mixed type/runtime import fails", () => {
  const violations = checkFiles([
    file(
      "transpiler",
      'import { type Diagnostic, SCHEMA_VERSION } from "@skott-lang/protocol";\n',
    ),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /must be type-only/);
});

test("transpiler -> protocol dynamic import fails", () => {
  const violations = checkFiles([
    file("transpiler", 'const m = await import("@skott-lang/protocol");\n'),
  ]);
  assert.equal(violations.length, 1);
});

test("allowed edges and external imports pass", () => {
  const violations = checkFiles([
    file("policy-sandbox", 'import { DiagnosticSchema } from "@skott-lang/protocol";\nimport { spawn } from "node:child_process";\n'),
    file("cli", 'import { spawn } from "node:child_process";\nimport { transpile } from "@skott-lang/transpiler";\n'),
    file("protocol", 'import { z } from "zod";\n'),
  ]);
  assert.deepEqual(violations, []);
});

test("node:child_process outside policy-sandbox/cli is forbidden", () => {
  const violations = checkFiles([
    file("compiler-adapter", 'import { spawn } from "node:child_process";\n'),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /compiler-adapter -> node:child_process/);
});

test("relative runtime transpiler -> protocol import fails", () => {
  const violations = checkFiles([
    file("transpiler", 'import { SCHEMA_VERSION } from "../../protocol/src/index.ts";\n'),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /transpiler -> protocol must be type-only/);
});

test("relative import type transpiler -> protocol is allowed", () => {
  const violations = checkFiles([
    file("transpiler", 'import type { Diagnostic } from "../../protocol/src/index.ts";\n'),
  ]);
  assert.deepEqual(violations, []);
});

test("relative protocol -> transpiler import is forbidden and named", () => {
  const violations = checkFiles([
    file("protocol", 'import { transpile } from "../../transpiler/src/index.ts";\n'),
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /protocol -> transpiler/);
});

test("relative same-package import is allowed", () => {
  const violations = checkFiles([file("transpiler", 'import { lex } from "./lexer.ts";\n')]);
  assert.deepEqual(violations, []);
});

test("site -> compiler package is forbidden", () => {
  const violations = checkFiles([
    { file: "site/src/index.ts", source: 'import { transpile } from "@skott-lang/transpiler";\n' },
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /site -> transpiler/);
});

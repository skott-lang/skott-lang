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
    file("transpiler", 'import { type Diagnostic, SCHEMA_VERSION } from "@skott-lang/protocol";\n'),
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
    file(
      "policy-sandbox",
      'import { DiagnosticSchema } from "@skott-lang/protocol";\nimport { spawn } from "node:child_process";\n',
    ),
    { file: "packages/cli/src/remote.ts", source: 'import { spawn } from "node:child_process";\n' },
    file("cli", 'import { transpile } from "@skott-lang/transpiler";\n'),
    file("protocol", 'import { z } from "zod";\n'),
  ]);
  assert.deepEqual(violations, []);
});

test("node:child_process in cli outside the ssh/rsync wrapper is forbidden (INTERIM-UNSAFE one call site)", () => {
  const violations = checkFiles([file("cli", 'import { spawn } from "node:child_process";\n')]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /cli -> node:child_process is forbidden/);
});

test("failing fixture: a tree adding such an import makes check-deps exit non-zero", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "skott-check-deps-fixture-"));
  const dir = join(root, "packages", "cli", "src");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "index.ts"),
    'import { spawn } from "node:child_process";\nspawn("true");\n',
  );
  const script = new URL("./check-deps.ts", import.meta.url).pathname;
  const bad = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /cli -> node:child_process/);
  const good = spawnSync(process.execPath, [script, new URL("../", import.meta.url).pathname], {
    encoding: "utf8",
  });
  assert.equal(good.status, 0, good.stderr);
});

test("cap F1 sibling: an unreadable subdir inside an existing src tree fails check-deps (never a truncated-scan pass)", async (t) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("chmod 0o000 is ineffective as root");
    return;
  }
  const { spawnSync } = await import("node:child_process");
  const { chmodSync, mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "skott-check-deps-unreadable-"));
  const src = join(root, "packages", "cli", "src");
  mkdirSync(join(src, "secret"), { recursive: true });
  writeFileSync(join(src, "index.ts"), "export const ok = 1;\n");
  writeFileSync(join(src, "secret", "hidden.ts"), "export const hidden = 1;\n");
  const script = new URL("./check-deps.ts", import.meta.url).pathname;
  chmodSync(join(src, "secret"), 0o000);
  try {
    const bad = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
    assert.notEqual(bad.status, 0, "scan failure must not exit 0 on a truncated tree");
  } finally {
    chmodSync(join(src, "secret"), 0o755);
  }
});

test("non-literal dynamic import fails closed (round-2 regression)", () => {
  const violations = checkFiles([
    file("cli", 'const spec = "node:child_process"; const m = await import(spec);\n'),
    file("compiler-adapter", 'const m = await import(`node:${"child_process"}`);\n'),
  ]);
  assert.equal(violations.length, 2, violations.join(" | "));
  assert.match(violations[0] ?? "", /non-literal dynamic import/);
});

test("literal dynamic import of node:child_process in cli index is forbidden", () => {
  const violations = checkFiles([file("cli", 'const m = await import("node:child_process");\n')]);
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /child_process/);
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

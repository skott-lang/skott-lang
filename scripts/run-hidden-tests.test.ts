// Tests for scripts/run-hidden-tests.ts (E05-S02 AC1): pure case
// comparison, byte input via stdin_b64, malformed files fail closed,
// CLI exit codes 0/1/3.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { caseStdin, checkCase, parseCases, type HiddenCase } from "./run-hidden-tests.ts";

const CASE: HiddenCase = {
  name: "c1",
  category: "happy",
  stdin: "x\n",
  args: [],
  stdout: "y\n",
  exit: 0,
};

test("checkCase: exact match passes; exit, stdout, spawn error fail", () => {
  assert.equal(checkCase(CASE, { stdout: "y\n", exit: 0 }).ok, true);
  assert.equal(checkCase(CASE, { stdout: "y\n", exit: 2 }).ok, false);
  assert.equal(checkCase(CASE, { stdout: "z\n", exit: 0 }).ok, false);
  assert.equal(checkCase(CASE, { stdout: "", exit: null, error: "boom" }).ok, false);
  assert.equal(checkCase(CASE, { stdout: "", exit: null }).ok, false);
});

test("caseStdin: utf8 string and base64 bytes", () => {
  assert.equal(caseStdin(CASE).toString("utf8"), "x\n");
  assert.deepEqual(
    [...caseStdin({ ...CASE, stdin: undefined, stdin_b64: "MQD/Mg==" })],
    [0x31, 0x00, 0xff, 0x32],
  );
});

test("parseCases rejects malformed files", () => {
  assert.throws(() => parseCases("{}"));
  assert.throws(() => parseCases('{"task":"t","shape":"s","cases":[]}'));
  assert.throws(() =>
    parseCases(
      '{"task":"t","shape":"s","cases":[{"name":"c","category":"happy","args":[],"stdout":"","exit":0,"stdin":"a","stdin_b64":"YQ=="}]}',
    ),
  );
});

test("CLI: silent exit-0 binary passes an empty-stdout case; missing binary exits 3", () => {
  const root = mkdtempSync(join(tmpdir(), "hidden-tests-"));
  const fakeBin = join(root, "fakebin");
  writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
  chmodSync(fakeBin, 0o755);
  const task = join(root, "t1", "hidden-tests");
  mkdirSync(task, { recursive: true });
  writeFileSync(
    join(task, "cases.json"),
    JSON.stringify({
      task: "t1",
      shape: "parsing/validation",
      cases: [
        { name: "ok", category: "happy", stdin: "", args: [], stdout: "", exit: 0 },
        { name: "bad", category: "invalid", stdin: "", args: [], stdout: "nope\n", exit: 0 },
      ],
    }),
  );
  const script = join(process.cwd(), "scripts", "run-hidden-tests.ts");
  const run = spawnSync(process.execPath, [script, fakeBin, join(root, "t1")], {
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /PASS t1\/ok/);
  assert.match(run.stdout, /FAIL t1\/bad/);

  const missing = spawnSync(process.execPath, [script, "/nonexistent/bin", join(root, "t1")], {
    encoding: "utf8",
  });
  assert.equal(missing.status, 3);
});

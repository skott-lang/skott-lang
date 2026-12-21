// Tests for scripts/check-io-primitives.ts (E05-S10 AC2): the
// checker must reject a task that uses a FAILed primitive, accept
// the same task when the primitive PASSes, and fail closed when
// the gate file has no verdict table.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkTasksAgainstGate, parseIoProbeGate, type TaskFile } from "./check-io-primitives.ts";

const GATE_FAIL_STDIN = [
  "# M4 I/O probe",
  "",
  "| Primitive | Verdict | Evidence |",
  "| --- | --- | --- |",
  "| args | PASS | probe_args run |",
  "| stdin | FAIL | probe_stdin did not build |",
  "| file | PASS | probe_file run |",
  "",
  "Restriction: task design in E05-S02 is restricted to args, file.",
  "",
].join("\n");

const GATE_ALL_PASS = GATE_FAIL_STDIN.replace("| stdin | FAIL |", "| stdin | PASS |");

const STDIN_TASK: TaskFile[] = [
  {
    path: "t1/main.rt",
    text: "fn main() {\n    let mut line = String::new();\n    let _ = stdin.lock().read_line(&mut line);\n}\n",
  },
];

test("parseIoProbeGate reads the 3 verdict rows", () => {
  const verdicts = parseIoProbeGate(GATE_FAIL_STDIN);
  assert.equal(verdicts.args, "PASS");
  assert.equal(verdicts.stdin, "FAIL");
  assert.equal(verdicts.file, "PASS");
});

test("parseIoProbeGate throws without a complete table", () => {
  assert.throws(() => parseIoProbeGate("# no table here\n"));
});

test("checker rejects a task using a FAILed stdin primitive", () => {
  const verdicts = parseIoProbeGate(GATE_FAIL_STDIN);
  const violations = checkTasksAgainstGate(verdicts, STDIN_TASK);
  assert.equal(violations.length, 1);
  assert.equal(violations[0]?.primitive, "stdin");
  assert.equal(violations[0]?.line, 3);
});

test("checker accepts the same task when stdin PASSes", () => {
  const verdicts = parseIoProbeGate(GATE_ALL_PASS);
  assert.deepEqual(checkTasksAgainstGate(verdicts, STDIN_TASK), []);
});

test("checker accepts tasks that avoid the FAILed primitive", () => {
  const verdicts = parseIoProbeGate(GATE_FAIL_STDIN);
  const files: TaskFile[] = [{ path: "t1/main.rt", text: "fn main() { let a = env::args(); }\n" }];
  assert.deepEqual(checkTasksAgainstGate(verdicts, files), []);
});

test("CLI exits 1 on a violating task and 3 without a gate file", () => {
  const root = mkdtempSync(join(tmpdir(), "io-primitives-"));
  const gate = join(root, "M4-io-probe.md");
  const tasks = join(root, "bench-tasks", "t1");
  mkdirSync(tasks, { recursive: true });
  writeFileSync(gate, GATE_FAIL_STDIN);
  writeFileSync(join(tasks, "main.rt"), STDIN_TASK[0]?.text ?? "");
  const script = join(process.cwd(), "scripts", "check-io-primitives.ts");
  const bad = spawnSync(process.execPath, [script, gate, join(root, "bench-tasks")], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /VIOLATION t1\/main\.rt:3 uses FAILed primitive stdin/);
  const missing = spawnSync(process.execPath, [script, join(root, "absent.md"), tasks], {
    encoding: "utf8",
  });
  assert.equal(missing.status, 3);
});

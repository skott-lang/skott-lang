/**
 * Failure-path tests for the eval gate (E04-S08 AC1 verify): the real
 * asks.jsonl passes (exit 0); a copy with every `check` ask removed
 * fails (exit 1) naming the missing command. Run:
 *   node --test jeeves/eval/check-asks.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const GATE = join(HERE, "check-asks.mjs");
const ASKS = join(HERE, "asks.jsonl");

function runGate(path) {
  return spawnSync(process.execPath, [GATE, path], { encoding: "utf8" });
}

test("real asks.jsonl passes the gate (exit 0)", () => {
  const res = runGate(ASKS);
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.match(res.stdout, /validate\(\) rejected: 0/);
});

test("removing one command's asks makes the gate exit 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-eval-test-"));
  try {
    const kept = readFileSync(ASKS, "utf8")
      .split("\n")
      .filter((line) => {
        if (line.trim().length === 0) return false;
        return JSON.parse(line).expected?.[0] !== "check";
      });
    const strippedPath = join(dir, "asks.jsonl");
    writeFileSync(strippedPath, `${kept.join("\n")}\n`);
    const res = runGate(strippedPath);
    assert.equal(res.status, 1, `expected exit 1, stdout:\n${res.stdout}`);
    assert.match(res.stderr, /command check has 0 asks/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E04-S02: a malformed remote-run argv is rejected through the shared policy mapper (exit 1)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-eval-test-"));
  try {
    const lines = readFileSync(ASKS, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        const row = JSON.parse(line);
        // Drop --session <id> from the remote-run row: the shared mapper
        // must report the structural failure and the gate must fail.
        if (Array.isArray(row.expected) && row.expected[0] === "remote-run") {
          const at = row.expected.indexOf("--session");
          row.expected = [...row.expected.slice(0, at), ...row.expected.slice(at + 2)];
        }
        return JSON.stringify(row);
      });
    const brokenPath = join(dir, "asks.jsonl");
    writeFileSync(brokenPath, `${lines.join("\n")}\n`);
    const res = runGate(brokenPath);
    assert.equal(res.status, 1, `expected exit 1, stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stderr, /remote-run: expected/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("frozen remote-run rows (no --yes token) pass via the gate's explicit ctx.yes confirmation (E04-S02 fix round)", () => {
  // The two frozen remote-run rows carry no --yes token and asks.jsonl
  // cannot be edited; the gate supplies confirmation explicitly in the
  // mapper context. If that ctx.yes is dropped, validate()'s ask-first
  // gate rejects both rows and this test fails.
  const rows = readFileSync(ASKS, "utf8").split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l));
  const remote = rows.filter((r) => Array.isArray(r.expected) && r.expected[0] === "remote-run");
  assert.equal(remote.length, 2);
  assert.ok(remote.every((r) => !r.expected.includes("--yes")), "frozen rows have no --yes token");
  const res = runGate(ASKS);
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.match(res.stdout, /remote-run: 2/);
  assert.match(res.stdout, /validate\(\) rejected: 0/);
});

test("remote-env is not in the gate's per-command minimum at all (internal CLI probe, out of the agent allow-list)", () => {
  // E04-S02 round 3: remote-env left the closed CommandName enum, so
  // the pre-registered >=1-per-command minimum needs no exemption.
  // If it re-entered COMMAND_NAMES without an ask, the real-file gate
  // above would exit 1; here we pin its absence from the counts.
  const res = runGate(ASKS);
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.doesNotMatch(res.stdout, /remote-env:/);
});

test("an unreadable asks file fails closed (exit 1, logged)", () => {
  const res = runGate(join(HERE, "does-not-exist.jsonl"));
  assert.equal(res.status, 1);
  assert.match(res.stderr, /FAIL: cannot read/);
});

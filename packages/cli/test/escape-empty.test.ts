// E02-S04 AC5: `skott check` in a project with no `.skott` files prints
// a hint containing `skott init`, exits 0 with state "empty". Runs in an
// empty temp dir with HOME redirected to a temp dir (never the real
// ~/.config).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/index.ts";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

test("AC5: skott check in an empty dir hints `skott init`, exits 0, state empty", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "skott-empty-proj-"));
  const home = mkdtempSync(join(tmpdir(), "skott-empty-home-"));
  const c = capture();
  const code = await main(["check"], { cwd, env: { HOME: home }, ...c });
  assert.equal(code, 0);
  const all = [...c.out, ...c.err].join("\n");
  assert.match(all, /skott init/);
  assert.match(all, /state: empty|state.*empty|empty/);
});

test("AC5: skott check --json in an empty dir emits an empty-state event + final object", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "skott-empty-proj-"));
  const home = mkdtempSync(join(tmpdir(), "skott-empty-home-"));
  const c = capture();
  const code = await main(["check", "--json"], { cwd, env: { HOME: home }, ...c });
  assert.equal(code, 0);
  const lines = c.out.map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.ok(lines.length >= 2, "empty-state event plus final object");
  const event = lines.find((l) => l.event === "check-empty");
  assert.equal(event?.state, "empty");
  assert.match(String(event?.hint ?? ""), /skott init/);
  const last = lines[lines.length - 1]!;
  assert.equal(last.command, "check");
  assert.equal(last.exit, 0);
  assert.match([...c.out, ...c.err].join("\n"), /skott init/);
});

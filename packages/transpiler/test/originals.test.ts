// The sha256-tamper guard in ./originals.ts must fail closed. Exercised in
// a subprocess because ensureOriginals() memoises per process and the real
// cache must never be mutated by a test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

test("originals: a tampered cache entry is refused, never used", () => {
  const cache = mkdtempSync(join(tmpdir(), "skott-originals-tamper-"));
  const relDir = join(cache, "rattle", "tests", "first_programs", "bank", "src");
  mkdirSync(relDir, { recursive: true });
  writeFileSync(join(relDir, "main.rt"), "tampered bytes, not the upstream original\n");
  const helperUrl = pathToFileURL(
    join(fileURLToPath(new URL(".", import.meta.url)), "originals.ts"),
  ).href;
  const probe = mkdtempSync(join(tmpdir(), "skott-originals-probe-"));
  const script = join(probe, "probe.mjs");
  writeFileSync(
    script,
    `import { readOriginal } from ${JSON.stringify(helperUrl)};\nreadOriginal("bank");\n`,
  );
  const res = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, SKOTT_ORIGINALS_CACHE: cache },
  });
  assert.notEqual(res.status, 0, "tampered cache must fail closed");
  assert.match(
    res.stderr,
    /sha256 mismatch for cached rattle\/tests\/first_programs\/bank\/src\/main\.rt/,
  );
});

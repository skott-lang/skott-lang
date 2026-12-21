// E06-S07: bench/results.json parsing (fail closed), per-arm aggregation
// from the JSON values, and the pending/measured page source contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseBenchResults,
  parseBenchManifest,
  aggregateArms,
  formatInt,
  formatWallMs,
} from '../src/lib/bench-results.mjs';

const read = (p) => readFileSync(join(import.meta.dirname, '..', p), 'utf8');

const pins = {
  verus: { version: '0.2026.12.20.7c69201', releaseZipSha256: 'e'.repeat(64), binarySha256: 'a'.repeat(64) },
  rust: {
    toolchain: '1.100.1-x86_64-unknown-linux-gnu',
    rustcSha256: 'b'.repeat(64),
    rustcVersionOutputSha256: 'c'.repeat(64),
  },
  z3: { version: '4.16.0', sha256: 'd'.repeat(64) },
};
const tokens = (total) => ({
  inputUncachedTokens: total - 38,
  cacheWriteTokens: 10,
  cacheReadTokens: 20,
  outputTokens: 5,
  reasoningTokens: 3,
  totalTokens: total,
});
const cell = (arm, median, min, max, successCount, wallMs) => ({
  taskId: 'task-a',
  arm,
  modelSnapshotId: 'claude-sonnet-4-20250514',
  seeds: 3,
  successCount,
  medianTotalTokens: median,
  minTotalTokens: min,
  maxTotalTokens: max,
  medianTokens: tokens(median),
  medianWall: { llmWaitMs: wallMs - 30000, toolTimeMs: 30000 },
});
const fixtureReport = {
  schemaVersion: 2,
  tag: 'bench-v1',
  generatedAt: '2026-12-21T00:02:00.000Z',
  runHost: 'r141',
  buildHost: 'r38',
  toolchain: pins,
  timingComparability: 'wall',
  cells: [
    cell('skott', 41000, 38000, 47000, 3, 150000),
    cell('rt', 58000, 52000, 64000, 2, 180000),
    cell('rattle-nomcp', 97000, 88000, 106000, 3, 210000),
    cell('verus', 124000, 110000, 140000, 1, 300000),
  ],
  failures: [
    {
      resultId: 'run-failed-1',
      taskId: 'task-a',
      arm: 'rt',
      modelSnapshotId: 'claude-sonnet-4-20250514',
      seed: 2,
      status: 'failed',
      reasons: ['proof failed'],
    },
    {
      resultId: 'run-capped-1',
      taskId: 'task-a',
      arm: 'verus',
      modelSnapshotId: 'claude-sonnet-4-20250514',
      seed: 0,
      status: 'capped',
      reasons: ['usd cap hit'],
    },
  ],
};

test('AC1: aggregates equal the fixture JSON values per arm (1 cell per arm)', () => {
  const report = parseBenchResults(JSON.stringify(fixtureReport));
  const arms = aggregateArms(report);
  assert.deepEqual(
    arms.map((a) => a.id),
    ['skott', 'rt', 'rattle-nomcp', 'verus'],
  );
  assert.equal(arms[0].tokensMedian, 41000);
  assert.equal(arms[0].tokensMin, 38000);
  assert.equal(arms[0].tokensMax, 47000);
  assert.equal(arms[0].wallMedianMs, 150000);
  assert.equal(formatInt(arms[0].tokensMedian), '41,000');
  assert.equal(formatWallMs(arms[0].wallMedianMs), '150.0 s');
  assert.equal(arms[1].tokensMedian, 58000);
  assert.equal(arms[1].successCount, 2);
  assert.equal(arms[1].seeds, 3);
  assert.equal(arms[3].tokensMedian, 124000);
  assert.equal(arms[3].wallMedianMs, 300000);
});

test('AC5: 1 failed + 1 capped fixture run are both kept, never hidden', () => {
  const report = parseBenchResults(JSON.stringify(fixtureReport));
  assert.equal(report.failures.length, 2);
  assert.deepEqual(
    report.failures.map((f) => [f.resultId, f.status]),
    [
      ['run-failed-1', 'failed'],
      ['run-capped-1', 'capped'],
    ],
  );
});

test('AC2: absent file parses to null (pending), present malformed file fails closed', () => {
  assert.equal(parseBenchResults(null), null);
  assert.equal(parseBenchResults(undefined), null);
  assert.throws(() => parseBenchResults('{nope'), /not valid JSON.*fail closed/);
  assert.throws(() => parseBenchResults('[]'), /fail closed/);
});

test('fail-closed rejects: median>max, success>seeds, unknown arm, dropped pin, reasonless failure, mixed without cpu', () => {
  const bad = (mutate) => {
    const copy = structuredClone(fixtureReport);
    mutate(copy);
    return JSON.stringify(copy);
  };
  assert.throws(() => parseBenchResults(bad((r) => { r.cells[0].medianTotalTokens = 99999; })), /min <= median <= max/);
  assert.throws(() => parseBenchResults(bad((r) => { r.cells[0].successCount = 99; })), /successCount exceeds seeds/);
  assert.throws(() => parseBenchResults(bad((r) => { r.cells[0].arm = 'python'; })), /not a known arm/);
  assert.throws(() => parseBenchResults(bad((r) => { delete r.toolchain.verus.releaseZipSha256; })), /64 lowercase hex/);
  assert.throws(() => parseBenchResults(bad((r) => { r.failures[0].reasons = []; })), /reasons/);
  assert.throws(() => parseBenchResults(bad((r) => { r.timingComparability = 'mixed'; })), /medianCpuSeconds is required/);
  assert.throws(() => parseBenchResults(bad((r) => { r.schemaVersion = 1; })), /schemaVersion must be 2/);
  assert.throws(() => parseBenchResults(bad((r) => { r.surprise = true; })), /unknown field/);
});

test('manifest facts: absent -> null; valid -> hosts+pin versions only; malformed/invalid -> throws', () => {
  assert.equal(parseBenchManifest(null), null);
  const manifest = {
    manifestVersion: 1,
    hosts: { buildHost: 'r38', runHost: 'r141' },
    hostLoadThresholdLoad1m: 4,
    pins,
    paths: { verusBinary: '/data/skott-run/verus/verus' },
  };
  const facts = parseBenchManifest(JSON.stringify(manifest));
  assert.equal(facts.buildHost, 'r38');
  assert.equal(facts.runHost, 'r141');
  assert.equal(facts.pins.verusVersion, pins.verus.version);
  assert.equal(facts.pins.rustToolchain, pins.rust.toolchain);
  assert.equal(facts.pins.z3Version, pins.z3.version);
  // Host paths from the manifest are never carried into render facts.
  assert.equal(JSON.stringify(facts).includes('/data/'), false);
  assert.throws(() => parseBenchManifest('{bad'), /not valid JSON/);
  assert.throws(
    () => parseBenchManifest(JSON.stringify({ hosts: { buildHost: 'r38' }, pins })),
    /runHost/,
  );
  assert.throws(
    () => parseBenchManifest(JSON.stringify({ hosts: { buildHost: 'r38', runHost: 'r141' }, pins: { ...pins, z3: { version: '4.16.0' } } })),
    /fail closed/,
  );
});

test('page source: AC3/AC4 literals, pending label, real-file seam, no fixture numbers', () => {
  const page = read('src/pages/benchmark.astro');
  // AC4 verbatim rerun commands.
  assert.match(page, /skott bench run --tag bench-v1/);
  assert.match(page, /skott bench verify/);
  // AC3 requirement verbatim + comparison + negative-results rule.
  assert.match(page, /x86-64 \+ AVX2 Linux required/);
  assert.match(page, /compared with plain `\.rt` and with Rattle without MCP/);
  assert.match(page, /Negative results are published\./);
  assert.match(page, /Models are named with dated IDs/);
  // AC2 pending label.
  assert.match(page, /First run pending/);
  // Values come from the real validated files through the data seam.
  assert.match(page, /getBenchResults\(\)/);
  assert.match(page, /getBenchManifest\(\)/);
  assert.match(page, /aggregateArms\(report\)/);
  // No illustrative benchmark numbers in the route source.
  assert.doesNotMatch(page, /41k|58k|97k|124k/);
  // Round 2 (item 2): hero lede keeps only the contract sentence; the
  // metric explanation lives with the measured Results panel only.
  assert.match(page, /lede="The method below is the contract the run will be judged against\."/);
  assert.doesNotMatch(page, /lede="[^"]*Total tokens, lower is better/);
});

test('round 2 pending dist: results region has no bars/meter/segmented control; arms listed as plain names; no visible metric sentence', { skip: !existsSync(join(import.meta.dirname, '..', 'dist', 'benchmark', 'index.html')) && 'no dist build — run pnpm --filter site build first' }, () => {
  const html = readFileSync(join(import.meta.dirname, '..', 'dist', 'benchmark', 'index.html'), 'utf8');
  // This dist is built with no bench/results.json (pending state).
  assert.match(html, /First run pending/);
  // Results region = from its heading to the next panel heading.
  const start = html.indexOf('bench-results-h');
  const end = html.indexOf('bench-table-h');
  assert.ok(start >= 0 && end > start, 'results + table headings present in dist');
  const region = html.slice(start, end);
  assert.doesNotMatch(region, /data-bench-bar/);
  assert.doesNotMatch(region, /<meter[\s>]/);
  assert.doesNotMatch(region, /role="(?:meter|progressbar)"/);
  assert.doesNotMatch(region, /aria-label="Metric"/);
  assert.doesNotMatch(region, /Wall time/);
  // Pending message + every arm that will be compared, names only.
  assert.match(region, /First run pending\. No results yet/);
  assert.match(region, /<li>Skott syntax<\/li>/);
  assert.match(region, /<li>plain \.rt<\/li>/);
  assert.match(region, /<li>Rattle without MCP<\/li>/);
  assert.match(region, /<li>Verus<\/li>/);
  // Rerun instructions remain on the pending page (AC2/AC4).
  assert.match(html, /skott bench run --tag bench-v1/);
  assert.match(html, /skott bench verify/);
  // Item 2: visible metric sentence absent everywhere in pending state
  // (strip <script> — the toggle note strings there never render pending).
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, '');
  assert.doesNotMatch(visible, /Total tokens, lower is better, median of 3 seeds\./);
  assert.match(visible, /The method below is the contract the run will be judged against\./);
});

// E06-S02: every Status in the docs syntax reference must agree with
// docs/grammar-coverage.md (read at test time). The construct -> production
// map is explicit: adding a syntax.md row without a map entry fails here,
// forcing the row to be tied to a coverage production.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteRoot, '..');

const CONSTRUCT_TO_PRODUCTION = {
  'record': 'parseRecord',
  'switch expression': 'parseMatch',
  'in / ref borrows': 'parseParam',
  'mut fn': 'tryParseFn',
  'requires / ensures': 'tryParseFn',
  'trait declarations': 'parseTrait',
  'rt { ... } escape hatch': 'parseRtBlock',
};

test('syntax.md: every construct status agrees with grammar-coverage.md', () => {
  const coverage = readFileSync(join(repoRoot, 'docs', 'grammar-coverage.md'), 'utf8');
  const statusByProduction = new Map();
  for (const line of coverage.split('\n')) {
    const m = line.match(/^\| `([^`]+)` \| (\w+) \|/);
    if (m) statusByProduction.set(m[1], m[2]);
  }

  const syntax = readFileSync(join(siteRoot, 'src', 'content', 'docs', 'syntax.md'), 'utf8');
  const rows = [];
  for (const line of syntax.split('\n')) {
    const m = line.match(/^\| ([^|]+) \| `[^`]*` \| (\w+) \|/);
    if (m) rows.push({ construct: m[1].trim(), status: m[2] });
  }
  assert.ok(rows.length > 0, 'no construct rows parsed from syntax.md');

  for (const row of rows) {
    const production = CONSTRUCT_TO_PRODUCTION[row.construct];
    assert.ok(production, `syntax.md construct "${row.construct}" has no coverage production mapping`);
    const coverageStatus = statusByProduction.get(production);
    assert.ok(coverageStatus, `coverage production ${production} not found`);
    assert.equal(
      row.status,
      coverageStatus,
      `syntax.md marks "${row.construct}" as ${row.status} but ${production} is ${coverageStatus} in grammar-coverage.md`,
    );
  }
});

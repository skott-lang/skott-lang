// E06-S04: proof-tick component + popover island.
// Pure lib checks (tick mapping, popover data, hast builders) run
// always; dist checks run after `pnpm --filter site build` at both
// SITE_BASE values: tick counts vs proofs/*.json, the exact AC1
// wording, the JS-off static list, the reduced-motion rule, one
// delegated island per page, and the served generated .rt files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHECKED_WORDING,
  proofMetaLine,
  proofPopoverData,
  tickDelayMs,
  tickHast,
  ticksByLine,
} from '../src/lib/proof-ticks.mjs';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteRoot, '..');
const dist = join(siteRoot, 'dist');
const hasDist = existsSync(join(dist, 'index.html'));
const rawBase = (process.env.SITE_BASE ?? '/').trim();
const base = `/${rawBase.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '') + '/';
const skip = !hasDist && 'no dist build — run pnpm --filter site build first';
const read = (p) => readFileSync(p, 'utf8');
const walk = (dir, exts) => {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, exts));
    else if (!exts || exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
};

const twiceDoc = JSON.parse(read(join(repoRoot, 'proofs/twice-doc.json')));

test('lib: ticksByLine maps 1-based proof lines to tick records', () => {
  const byLine = ticksByLine(twiceDoc);
  assert.equal(byLine.size, twiceDoc.ticks.length);
  for (const tick of twiceDoc.ticks) assert.deepEqual(byLine.get(tick.line), tick);
});

test('lib: proofPopoverData derives rev7, date and base-prefixed .rt href', () => {
  const root = proofPopoverData(twiceDoc, '/');
  assert.equal(root.rev7, twiceDoc.stamp.compilerRev.slice(0, 7));
  assert.equal(root.date, twiceDoc.stamp.date);
  assert.equal(root.rtHref, '/proofs/twice-doc.rt');
  assert.equal(proofPopoverData(twiceDoc, '/skott-lang').rtHref, '/skott-lang/proofs/twice-doc.rt');
  assert.equal(proofPopoverData(twiceDoc, '/skott-lang/').rtHref, '/skott-lang/proofs/twice-doc.rt');
});

test('lib: meta line carries the exact AC1 wording plus rev7/date', () => {
  assert.equal(CHECKED_WORDING, 'checked by Rattle on the generated .rt');
  const line = proofMetaLine(proofPopoverData(twiceDoc, '/'));
  assert.ok(line.includes('checked by Rattle on the generated .rt'), line);
  assert.ok(line.includes(`proved with Rattle ${twiceDoc.stamp.compilerRev.slice(0, 7)}, ${twiceDoc.stamp.date}`), line);
  assert.equal(proofMetaLine({}), 'checked by Rattle on the generated .rt');
});

test('lib: tick sequence starts at 600ms and steps 250ms', () => {
  assert.equal(tickDelayMs(0), 600);
  assert.equal(tickDelayMs(1), 850);
  assert.equal(tickDelayMs(2), 1100);
});

test('lib: tickHast proved is a data-tick button; failed is a claim-free span', () => {
  const tick = { id: 'c1', kind: 'ensures', line: 3, statement: 'ensures ok;', status: 'proved' };
  const btn = tickHast(tick, { rev7: '3237c14', date: '2026-12-21', rtHref: '/proofs/x.rt' }, 1);
  assert.equal(btn.tagName, 'button');
  assert.equal(btn.properties.dataTick, true);
  assert.equal(btn.properties.dataStatement, 'ensures ok;');
  assert.equal(btn.properties.dataRev7, '3237c14');
  assert.equal(btn.properties.dataDate, '2026-12-21');
  assert.equal(btn.properties.dataRtHref, '/proofs/x.rt');
  assert.match(btn.properties.style, /animation-delay:850ms/);
  const failed = tickHast({ ...tick, status: 'failed' }, {}, 0);
  assert.equal(failed.tagName, 'span');
  assert.equal(failed.properties.dataTick, undefined);
  assert.match(failed.properties.className.join(' '), /border-dashed/);
});

const gettingStarted = hasDist && existsSync(join(dist, 'docs/getting-started/index.html'))
  ? read(join(dist, 'docs/getting-started/index.html'))
  : '';

test('AC1: one tick per proof tick on the bake fence, text label not colour alone', { skip: !gettingStarted && skip }, () => {
  const buttons = [...gettingStarted.matchAll(/<button[^>]*data-tick[^>]*>([\s\S]*?)<\/button>/g)];
  const proved = twiceDoc.ticks.filter((t) => t.status === 'proved');
  assert.equal(buttons.length, proved.length, 'data-tick button count must equal proved tick count in proofs/twice-doc.json');
  for (const [i, m] of buttons.entries()) {
    assert.ok(m[0].includes('proved'), `tick ${i} carries the word "proved"`);
    const tick = proved[i];
    assert.ok(m[0].includes(`data-statement="${tick.statement.replace(/"/g, '&quot;')}"`), `tick ${i} statement`);
    assert.ok(m[0].includes(`data-rev7="${twiceDoc.stamp.compilerRev.slice(0, 7)}"`), `tick ${i} rev7`);
    assert.ok(m[0].includes(`data-date="${twiceDoc.stamp.date}"`), `tick ${i} date`);
    assert.ok(m[0].includes(`data-rt-href="${base}proofs/twice-doc.rt"`), `tick ${i} rt href under SITE_BASE`);
  }
});

test('AC3: JS-off static tick list is in the raw HTML, one item per tick, with the wording', { skip: !gettingStarted && skip }, () => {
  const list = gettingStarted.match(/<ul[^>]*data-tick-list[^>]*>([\s\S]*?)<\/ul>/);
  assert.ok(list, 'static <ul data-tick-list> present without JS execution');
  const items = [...list[1].matchAll(/<li[ >]/g)];
  assert.equal(items.length, twiceDoc.ticks.length);
  assert.ok([...list[1].matchAll(/checked by Rattle on the generated \.rt/g)].length >= twiceDoc.ticks.length);
  const unescaped = list[1].replace(/&lt;|&#x3C;/g, '<').replace(/&gt;|&#x3E;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&');
  for (const tick of twiceDoc.ticks) assert.ok(unescaped.includes(tick.statement), `list names ${tick.statement}`);
});

test('AC2/AC5: exactly one delegated ProofTicks island on ticks pages, none per tick', { skip }, () => {
  const home = read(join(dist, 'index.html'));
  const count = (html, name) => [...html.matchAll(new RegExp(`component-url="[^"]*${name}[^"]*"`, 'g'))].length;
  for (const [name, html] of [['getting-started', gettingStarted], ['home', home]]) {
    assert.equal(count(html, 'ProofTicks'), 1, `${name}: one ProofTicks island`);
    assert.equal(count(html, 'ProofPopover'), 0, `${name}: no per-tick ProofPopover island`);
  }
  const plain = read(join(dist, 'docs/syntax/index.html'));
  assert.equal(count(plain, 'ProofTicks'), 0, 'docs page without a bake fence mounts no tick island');
});

test('AC2: generated .rt files are served in dist under the base path', { skip }, () => {
  for (const proofFile of readdirSync(join(repoRoot, 'proofs')).filter((n) => n.endsWith('.json'))) {
    const id = proofFile.slice(0, -'.json'.length);
    const built = join(dist, 'proofs', `${id}.rt`);
    assert.ok(existsSync(built), `dist/proofs/${id}.rt missing`);
    assert.equal(read(built), read(join(repoRoot, 'proofs', `${id}.rt`)), `dist/proofs/${id}.rt differs from proofs/${id}.rt`);
  }
});

test('AC6: built ProofTicks island chunk carries the Esc/hover/focus branches', { skip }, () => {
  const chunks = walk(join(dist, '_astro'), ['.js']).map(read).join('\n');
  for (const needle of ['Escape', 'data-proof-popover', 'data-tick', 'checked by Rattle on the generated .rt', 'View generated .rt']) {
    assert.ok(chunks.includes(needle), `island chunk missing branch string: ${needle}`);
  }
});

test('AC4: reduced-motion rule turns the tick animation off in the built CSS', { skip }, () => {
  const css = walk(join(dist, '_astro'), ['.css']).map(read).join('\n');
  const blocks = [...css.matchAll(/prefers-reduced-motion:reduce\)\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 1, 'built CSS carries a reduced-motion block');
  assert.ok(
    blocks.some((b) => /\.animate-tick-pop\{[^}]*animation\s*:\s*none/.test(b)),
    'tick-pop animation is none under reduced motion',
  );
});

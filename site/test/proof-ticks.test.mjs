// E06-S04: proof-tick component + popover island.
// Pure lib checks (tick mapping, popover data, hast builders) run
// always; dist checks run after `pnpm --filter site build` at both
// SITE_BASE values: tick counts vs proofs/*.json, the exact AC1
// wording, the JS-off static list, the reduced-motion rule, one
// delegated island per page, and the served generated .rt files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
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
  // Hover bridge over the 10px tick<->popover gap, both placements.
  for (const needle of ['top-full', '-top-2.5']) {
    assert.ok(chunks.includes(needle), `island chunk missing gap-bridge branch: ${needle}`);
  }
});

test('AC2: every live tick on Home and the gallery carries rev7/date (no unstamped ticks)', { skip }, () => {
  const stamp = 'data-rev7="3f9a2c1"';
  const home = read(join(dist, 'index.html'));
  const tickButtons = (html) => [...html.matchAll(/<button[\s\S]*?<\/button>/g)].map((m) => m[0]).filter((b) => b.includes('data-tick'));
  const homeButtons = tickButtons(home);
  assert.ok(homeButtons.length >= 5, `home live tick count ${homeButtons.length} (hero + proof-field)`);
  for (const [i, b] of homeButtons.entries()) {
    assert.ok(b.includes(stamp), `home tick ${i} missing rev7: ${b.slice(0, 160)}`);
    assert.ok(b.includes('data-date="2026-12-20"'), `home tick ${i} missing date`);
  }
  assert.match(home, /proved with Rattle 3f9a2c1, 2026-12-20/, 'home no-JS lists carry rev/date');
  // The gallery is dev-only (stripped from production dist by astro.config);
  // assert it whenever a build kept it, else the dev-daemon DOM drive covers it.
  const galleryPath = join(dist, 'design-system', 'index.html');
  if (existsSync(galleryPath)) {
    const galleryButtons = tickButtons(read(galleryPath));
    assert.ok(galleryButtons.length >= 5, `gallery live tick count ${galleryButtons.length}`);
    for (const [i, b] of galleryButtons.entries()) {
      assert.ok(b.includes(stamp), `gallery tick ${i} missing rev7: ${b.slice(0, 160)}`);
      assert.ok(b.includes('data-date="2026-12-20"'), `gallery tick ${i} missing date`);
    }
  }
});

test('AC2 endpoint: [id].rt GET serves 200+text for a baked proof and 404s every fail-closed branch', async () => {
  const route = await import(pathToFileURL(join(siteRoot, 'src/pages/proofs/[id].rt.ts')).href);
  const call = (id) => route.GET({ params: { id } });
  // Invalid ids (traversal, uppercase, empty) 404 before any file access.
  for (const id of ['../twice', 'TWICE', '', 'a/b']) {
    assert.equal((await call(id)).status, 404, `invalid id ${JSON.stringify(id)} must 404`);
  }
  // Valid 200: body equals the committed .rt, content-type is text/plain.
  const ok = await call('twice');
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-type') ?? '', /^text\/plain/);
  assert.equal(await ok.text(), read(join(repoRoot, 'proofs/twice.rt')));
  // Unknown id (no BakedProof) 404s.
  assert.equal((await call('no-such-proof')).status, 404, 'id without a BakedProof must 404');
  // Temp proofs dir: BakedProof present but .rt missing -> 404; add .rt -> 200;
  // remove the BakedProof -> 404 again. proofsDir resolves from process.cwd().
  const tmp = mkdtempSync(join(repoRoot, '.tmp-rt-endpoint-'));
  const cwdBefore = process.cwd();
  try {
    mkdirSync(join(tmp, 'site'), { recursive: true });
    mkdirSync(join(tmp, 'proofs'), { recursive: true });
    process.chdir(join(tmp, 'site'));
    writeFileSync(join(tmp, 'proofs/demo.json'), '{}');
    assert.equal((await call('demo')).status, 404, 'BakedProof without .rt must 404');
    writeFileSync(join(tmp, 'proofs/demo.rt'), 'demo rt body\n');
    const demo = await call('demo');
    assert.equal(demo.status, 200);
    assert.equal(await demo.text(), 'demo rt body\n');
    rmSync(join(tmp, 'proofs/demo.json'));
    assert.equal((await call('demo')).status, 404, '.rt without a BakedProof must 404');
    // Null proofs dir (neither candidate exists) -> 404.
    const empty = mkdtempSync(join(repoRoot, '.tmp-rt-endpoint-empty-'));
    try {
      mkdirSync(join(empty, 'site'), { recursive: true });
      process.chdir(join(empty, 'site'));
      assert.equal((await call('twice')).status, 404, 'missing proofs dir must 404');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  } finally {
    process.chdir(cwdBefore);
    rmSync(tmp, { recursive: true, force: true });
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

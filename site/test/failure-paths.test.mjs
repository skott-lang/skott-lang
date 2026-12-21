// Failure-path guards for the E06-S02 client logic (Search, MobileMenu,
// ArticleSurface copy). Source-level assertions: these branches only run in a
// browser, so the test pins the guard code that fails closed instead of
// opening; behaviour itself was driven live via playwright this run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p) => readFileSync(join(import.meta.dirname, '..', p), 'utf8');

test('MobileMenu: missing sheet fails closed, double-close is guarded, teardown cleans up', () => {
  const src = read('src/islands/MobileMenu.svelte');
  // toggle() with no #mobile-sheet in DOM must no-op, not throw/open.
  assert.match(src, /const el = sheet\(\);\s*\n\s*if \(!el\) return;/);
  // close() during the 150ms exit must be idempotent.
  assert.match(src, /if \(!el \|\| el\.hidden \|\| closing\) return;/);
  assert.match(src, /clearTimeout\(closeTimer\)/);
  // $effect cleanup removes both listeners and the pending timer.
  assert.match(src, /document\.removeEventListener\('keydown', onKeydown\)/);
  assert.match(src, /el\?\.removeEventListener\('click', onSheetClick\)/);
});

test('Search: pagefind load failure shows error state; stale responses are discarded', () => {
  const src = read('src/components/code/Search.astro');
  assert.match(src, /catch \{\s*\n\s*return false;/);
  assert.match(src, /if \(!ok \|\| !pf\) \{ show\('error'\); return; \}/);
  assert.match(src, /if \(mySeq !== seq\) return;/);
  // OVERLAY-EXIT: every show('none') (Escape/Enter/focusout/empty query)
  // funnels through hidePanel, which animates .search-exit before `hidden`;
  // a double-close mid-exit is guarded and reopening cancels the timer.
  assert.match(src, /if \(panel\.hidden \|\| closing\) return;/);
  assert.match(src, /panel\.classList\.add\('search-exit'\)/);
  assert.match(src, /closeTimer = setTimeout/);
  assert.match(src, /clearTimeout\(closeTimer\)/);
  assert.match(src, /\.search-exit \{ animation: search-out 150ms/);
});

test('ArticleSurface copy: clipboard failure falls back and restores the label', () => {
  const src = read('src/components/code/ArticleSurface.astro');
  assert.match(src, /await navigator\.clipboard\.writeText/);
  assert.match(src, /document\.execCommand\('copy'\)/);
  assert.match(src, /btn\.textContent = original/);
});

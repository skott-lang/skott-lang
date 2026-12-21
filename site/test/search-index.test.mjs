// E06-S02 AC3 verify script (run after `pnpm --filter site build`):
// loads dist/pagefind/pagefind.js in Node behind a fetch shim over dist/,
// runs the docs search exactly as the browser does — module imported from
// under the served base, so Pagefind's derived base matches production —
// and asserts single-prefix result URLs that resolve to real dist pages.
// SITE_BASE env selects the expected base ('/' default, '/skott-lang/' on
// GitHub Pages); run it once per build base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(siteRoot, 'dist');
const rawBase = (process.env.SITE_BASE ?? '/').trim();
const base = `/${rawBase.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '') + '/';
const baseSegment = base.replace(/^\/|\/$/g, '');
const hasIndex = existsSync(join(dist, 'pagefind', 'pagefind.js'));

test('AC3: pagefind results for "requires" are single-prefixed and resolve into dist', { skip: !hasIndex && 'no dist build — run pnpm --filter site build first' }, async () => {
  // Simulate the served layout: pagefind imported from <base>/pagefind/, so
  // the base Pagefind derives from import.meta.url is the served base —
  // the same construction that double-prefixed when the index was staged.
  const tmp = mkdtempSync(join(resolve(siteRoot, '..', '.tmp-search-index-')));
  try {
    const simRoot = baseSegment ? join(tmp, baseSegment) : tmp;
    cpSync(join(dist, 'pagefind'), join(simRoot, 'pagefind'), { recursive: true });

    globalThis.fetch = async (url) => {
      const clean = String(url).split('?')[0]; // strip ?ts= cache-busters
      const pfIdx = clean.lastIndexOf('/pagefind/');
      const rel = pfIdx >= 0
        ? `pagefind/${clean.slice(pfIdx + '/pagefind/'.length)}`
        : clean.endsWith('pagefind-entry.json')
          ? 'pagefind/pagefind-entry.json'
          : `pagefind/${clean.split('/').pop()}`;
      try {
        return new Response(readFileSync(join(dist, rel)), { status: 200 });
      } catch {
        return new Response('not found', { status: 404 });
      }
    };

    const pf = await import(pathToFileURL(join(simRoot, 'pagefind', 'pagefind.js')).href);
    pf.options({ basePath: `${base}pagefind/` });
    const res = await pf.search('requires');
    const datas = await Promise.all(res.results.map((r) => r.data()));
    assert.ok(datas.length >= 1, 'search("requires") returned no results');

    for (const d of datas) {
      let path = d.url.split('?')[0].replace(/^\/?file:\/+/, '/');
      const served = path.startsWith(tmp) ? path.slice(tmp.length) : path; // drop the simulated filesystem root
      assert.ok(served.startsWith('/'), `result URL ${d.url} has no served path`);
      const urlPath = served.startsWith(base) ? served : `/${served.replace(/^\//, '')}`;
      assert.ok(urlPath.startsWith(base), `result URL ${d.url} does not start with base ${base}`);
      if (baseSegment) {
        assert.ok(!urlPath.startsWith(`${base}${baseSegment}/`), `result URL ${d.url} is double-prefixed`);
      }
      const rel = urlPath.slice(base.length).replace(/^\//, '');
      const file = join(dist, rel, 'index.html');
      assert.ok(existsSync(file), `result URL ${d.url} (${urlPath}) does not resolve to ${file}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

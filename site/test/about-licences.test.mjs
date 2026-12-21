// E06-S10 checks (run after `pnpm --filter site build`, at both SITE_BASE
// values): P6 About/License/credits content, footer About/License link on
// every dist page, internal link check over all dist pages, 0 third-party
// request hosts in built assets, the collected dist/licenses/ texts, the
// shader legal header in the bundled chunk, and no github.com/skott-lang/*
// repo other than skott-lang/skott-lang anywhere in the built site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(siteRoot, 'dist');
const hasDist = existsSync(join(dist, 'index.html'));
const rawBase = (process.env.SITE_BASE ?? '/').trim();
const base = `/${rawBase.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '') + '/';
const skip = !hasDist && 'no dist build — run pnpm --filter site build first';

const walk = (dir, exts) => {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, exts));
    else if (!exts || exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
};
const read = (p) => readFileSync(p, 'utf8');
const htmlFiles = hasDist ? walk(dist, ['.html']) : [];
const aboutHtml = hasDist && existsSync(join(dist, 'about', 'index.html')) ? read(join(dist, 'about', 'index.html')) : '';
const decode = (s) => s.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const textOf = (html) => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

test('AC1/AC3: P6 states tooling layer, licence links, licensing and security path', { skip }, () => {
  const text = textOf(aboutHtml);
  assert.ok(text.includes('tooling layer over Rattle (Apache-2.0)'), 'tooling-layer statement missing');
  assert.ok(text.includes("Skott is not affiliated with Anthropic or Rattle's authors."), 'non-affiliation sentence missing');
  assert.ok(aboutHtml.includes('href="https://github.com/skott-lang/skott-lang/blob/main/LICENSE"'), 'LICENSE link missing/wrong repo');
  assert.ok(aboutHtml.includes('href="https://github.com/skott-lang/skott-lang/blob/main/NOTICE"'), 'NOTICE link missing/wrong repo');
  assert.ok(text.includes('Code is Apache-2.0. Docs prose is CC BY 4.0.'), 'code/docs licensing missing');
  assert.ok(text.includes('GitHub private vulnerability reporting'), 'security contact path missing');
  assert.ok(text.includes('maintainers are listed on GitHub'), 'maintainers path missing');
});

test('AC2: P6 privacy statement states all five claims', { skip }, () => {
  const text = textOf(aboutHtml).toLowerCase();
  for (const s of ['no accounts', 'no cookies', 'no analytics', 'no third-party requests', 'zero telemetry in the cli', 'user-configured escalation', 'compiler fetch use the network']) {
    assert.ok(text.includes(s), `privacy statement missing: ${s}`);
  }
});

test('AC5: P6 credits hold BSD-3 verbatim, Gaia line, stills label, self-hosted tiles, no endorsement', { skip }, () => {
  const text = textOf(aboutHtml);
  const bsd = read(join(siteRoot, 'public/vendor/black_hole_shader/LICENSE')).replace(/\s+/g, ' ').trim();
  assert.ok(bsd.startsWith('Copyright (c) 2020 Eric Bruneton'), 'vendored BSD-3 source changed unexpectedly');
  assert.ok(text.includes(bsd), 'P6 BSD-3 notice differs from the vendored licence file');
  assert.ok(text.includes('Sky map: ESA/Gaia/DPAC, CC BY-SA 3.0 IGO'), 'Gaia line missing');
  assert.ok(text.includes('fallback stills derived from the Gaia sky map are labelled CC BY-SA 3.0 IGO'), 'stills label missing');
  assert.ok(text.includes('star tiles are self-hosted'), 'self-hosted tiles statement missing');
  assert.ok(text.includes('separate works under CC BY-SA 3.0 IGO, not part of the Apache-2.0 code'), 'separate-works statement missing');
  assert.ok(text.includes("There is no endorsement by the shader's author."), 'no-endorsement statement missing');
});

test('AC5: shader licence, per-folder Gaia/stills licences and NOTICE rows exist', { skip }, () => {
  assert.ok(existsSync(join(dist, 'vendor/black_hole_shader/LICENSE.txt')), 'dist/vendor/black_hole_shader/LICENSE.txt missing');
  assert.equal(read(join(dist, 'vendor/black_hole_shader/LICENSE.txt')), read(join(siteRoot, 'public/vendor/black_hole_shader/LICENSE')), 'dist shader LICENSE.txt differs from vendored file');
  for (const p of ['public/vendor/gaia_sky_map/LICENSE.md', 'public/vendor/gaia_sky_map/NOTICE', 'public/stills/LICENSE.md', 'public/stills/NOTICE']) {
    assert.ok(existsSync(join(siteRoot, p)), `missing ${p}`);
  }
  assert.match(read(join(siteRoot, 'public/stills/LICENSE.md')), /CC BY-SA 3\.0 IGO/);
  assert.match(read(join(siteRoot, 'public/vendor/gaia_sky_map/LICENSE.md')), /CC BY-SA 3\.0 IGO/);
});

test('AC5: bundled stage chunk keeps the /*! legal header with the copyright notice', { skip }, () => {
  const js = walk(join(dist, '_astro'), ['.js']);
  const hit = js.filter((f) => { const t = read(f); return t.includes('/*!') && t.includes('Eric Bruneton'); });
  assert.ok(hit.length >= 1, 'no dist/_astro/*.js chunk carries a /*! Eric Bruneton legal header');
});

test('AC6: P6 lists font/icon licences and links the collected files', { skip }, () => {
  const text = textOf(aboutHtml);
  assert.match(text, /Syncopate[^]*?Apache-2\.0/, 'Syncopate / Apache-2.0 missing');
  assert.ok(text.includes('Geist and Geist Mono, SIL OFL 1.1'), 'Geist / SIL OFL 1.1 exact string missing');
  assert.match(text, /Lucide[^]*?ISC/, 'Lucide / ISC missing');
  for (const f of ['syncopate-LICENSE', 'geist-sans-LICENSE', 'geist-mono-LICENSE', 'lucide-LICENSE', 'pagefind-LICENSE', 'pagefind-LICENSE-vscode-ripgrep', 'black_hole_shader-LICENSE.txt', 'gaia_sky_map-LICENSE.md', 'gaia_stills-LICENSE.md']) {
    assert.ok(aboutHtml.includes(`href="${base}licenses/${f}"`), `P6 does not link ${base}licenses/${f}`);
  }
});

test('AC6: dist/licenses/ holds one verbatim licence file per package', { skip }, () => {
  const expected = {
    'syncopate-LICENSE': 'node_modules/@fontsource/syncopate/LICENSE',
    'geist-sans-LICENSE': 'node_modules/@fontsource/geist-sans/LICENSE',
    'geist-mono-LICENSE': 'node_modules/@fontsource/geist-mono/LICENSE',
    'lucide-LICENSE': 'node_modules/@lucide/astro/LICENSE',
    'pagefind-LICENSE': 'node_modules/pagefind/LICENSE/LICENSE',
    'pagefind-LICENSE-vscode-ripgrep': 'node_modules/pagefind/LICENSE/LICENSE-vscode-ripgrep',
    'black_hole_shader-LICENSE.txt': 'public/vendor/black_hole_shader/LICENSE',
    'gaia_sky_map-LICENSE.md': 'public/vendor/gaia_sky_map/LICENSE.md',
    'gaia_stills-LICENSE.md': 'public/stills/LICENSE.md',
  };
  for (const [dest, src] of Object.entries(expected)) {
    const got = join(dist, 'licenses', dest);
    assert.ok(existsSync(got), `dist/licenses/${dest} missing`);
    assert.equal(read(got), read(join(siteRoot, src)), `dist/licenses/${dest} differs from ${src}`);
  }
});

test('AC4: footer About/License link on every dist page', { skip }, () => {
  assert.ok(htmlFiles.length >= 5, 'expected several dist pages');
  for (const f of htmlFiles) {
    const html = read(f);
    assert.ok(html.includes(`href="${base}about/"`), `${relative(dist, f)}: footer About link missing`);
    assert.ok(html.includes('href="https://github.com/skott-lang/skott-lang/blob/main/LICENSE"'), `${relative(dist, f)}: footer License link missing`);
  }
});

test('link check: every internal href/src in dist resolves under base', { skip }, () => {
  const broken = [];
  for (const f of htmlFiles) {
    const html = read(f);
    const pageDir = relative(dist, dirname(f));
    for (const m of html.matchAll(/(?:href|src)\s*=\s*"([^"]*)"/g)) {
      const raw = m[1];
      if (!raw || raw.startsWith('#') || /^(https?:)?\/\//.test(raw) || /^(mailto:|tel:|data:|javascript:)/.test(raw)) continue;
      const clean = decode(raw).split('#')[0].split('?')[0];
      if (!clean) continue;
      let rel;
      if (clean.startsWith(base)) rel = clean.slice(base.length);
      else if (clean.startsWith('/')) { broken.push(`${relative(dist, f)} -> ${raw} (outside base ${base})`); continue; }
      else rel = pageDir ? `${pageDir}/${clean}` : clean;
      rel = rel.replace(/\/+$/, '');
      const candidates = rel === '' ? [join(dist, 'index.html')] : [join(dist, rel, 'index.html'), join(dist, rel)];
      if (!candidates.some((c) => existsSync(c))) broken.push(`${relative(dist, f)} -> ${raw}`);
    }
  }
  assert.deepEqual(broken, [], 'broken internal links:\n' + broken.join('\n'));
});

test('0 third-party request hosts in built html/css/js', { skip }, () => {
  const offenders = [];
  const patterns = [
    /<(?:script|img|link|source|video|audio|iframe|embed|track)\b[^>]*?\b(?:src|href)\s*=\s*["']https?:\/\//gi,
    /\bsrc\s*=\s*["']https?:\/\//g,
    /url\(\s*["']?https?:\/\//g,
    /@import\s+(?:url\()?\s*["']https?:\/\//g,
    /\bfetch\(\s*["']https?:\/\//g,
    /\bimport\(\s*["']https?:\/\//g,
  ];
  for (const f of walk(dist, ['.html', '.css', '.js'])) {
    const text = read(f);
    for (const re of patterns) if (re.test(text)) offenders.push(`${relative(dist, f)} matches ${re.source}`);
  }
  assert.deepEqual(offenders, [], 'third-party request hosts found:\n' + offenders.join('\n'));
});

test('every github.com/skott-lang/* URL in dist is the skott-lang/skott-lang repo', { skip }, () => {
  const bad = [];
  for (const f of walk(dist, ['.html', '.js', '.css', '.xml', '.txt', '.json', '.md'])) {
    for (const m of read(f).matchAll(/github\.com\/skott-lang\/([A-Za-z0-9._-]+)/g)) {
      if (m[1] !== 'skott-lang') bad.push(`${relative(dist, f)} -> github.com/skott-lang/${m[1]}`);
    }
  }
  assert.deepEqual(bad, [], 'wrong GitHub repo URLs:\n' + bad.join('\n'));
});

test('dist ships no internal codenames (L-E0 / feasibility-review)', { skip }, () => {
  const bad = [];
  for (const f of walk(dist, ['.html', '.js', '.css', '.xml', '.txt', '.json', '.md'])) {
    if (/L-E0|feasibility-review/.test(read(f))) bad.push(relative(dist, f));
  }
  assert.deepEqual(bad, [], 'internal codenames in dist: ' + bad.join(', '));
});

test('src fixtures carry no wrong-repo GitHub URL (pre-build guard)', () => {
  for (const f of walk(join(siteRoot, 'src'), ['.ts', '.astro', '.svelte', '.mjs'])) {
    for (const m of read(f).matchAll(/github\.com\/skott-lang\/([A-Za-z0-9._-]+)/g)) {
      assert.equal(m[1], 'skott-lang', `${relative(siteRoot, f)} -> github.com/skott-lang/${m[1]}`);
    }
  }
});

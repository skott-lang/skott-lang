// E06-S09 P5 Blog and changelog.
// AC1: /blog/ lists published posts newest first (date + title) and rss.xml
//      parses as XML with item count == published post count.
// AC2: one release markdown file (src/content/changelog/<version>.md) is both
//      the GitHub Release body (scripts/release-body.mjs output) and the
//      /blog/changelog/ entry — the test diffs the two renderings.
// AC3: 0 published posts -> no /blog/ route; >=1 post -> route exists (and
//      drafts stay out). Builds twice in a temp copy; the real tree is never
//      dirtied. The launch post itself belongs to the launch story, so the
//      temp builds use fixture posts only. (Dev parity, test below: the dev
//      server renders empty states at 0 posts; production builds omit.)
// AC4: a negative-benchmark post is required only when a docs/gates/ file
//      says the benchmark verdict is MISS on both. Verdict formats read:
//      an explicit "MISS on both" statement, or >=2 MISS verdict lines in a
//      benchmark gate file. While no such gate file exists the check passes
//      vacuously — the diagnostic below states that plainly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import { assertChangelogVersion, assertNoReservedBlogSlug, isoDate } from '../src/lib/blog-slugs.mjs';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteRoot, '..');
const dist = join(siteRoot, 'dist');
const rawBase = (process.env.SITE_BASE ?? '/').trim();
const base = `/${rawBase.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '') + '/';
const ORIGIN = (process.env.SITE_URL ?? 'https://skott-lang.github.io').replace(/\/$/, '');
const xml = new XMLParser({ ignoreAttributes: false });

/** Published (non-draft) blog entries in a content dir, frontmatter-lite. */
function publishedPostsIn(blogDir) {
  if (!existsSync(blogDir)) return [];
  return readdirSync(blogDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const text = readFileSync(join(blogDir, f), 'utf8');
      const field = (name) => text.match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1]?.trim();
      return { file: f, title: field('title'), date: field('date'), draft: field('draft') === 'true' };
    })
    .filter((p) => !p.draft);
}

function parseRss(file) {
  const doc = xml.parse(readFileSync(file, 'utf8'));
  const channel = doc?.rss?.channel;
  assert.ok(channel, `${file}: no rss/channel after XML parse`);
  const items = channel.item === undefined ? [] : (Array.isArray(channel.item) ? channel.item : [channel.item]);
  return { channel, items };
}

/** AC4 detector: benchmark verdict is MISS on both (see header for formats). */
function benchmarkMissedOnBoth(text) {
  if (!/benchmark/i.test(text)) return false;
  if (/miss on both/i.test(text) || /both[^.\n]*\bmiss\b/i.test(text)) return true;
  const missLines = text.split('\n').filter((l) => /\bverdict\b[^|\n]*\bmiss\b/i.test(l) || /\|\s*miss\s*\|/i.test(l));
  return missLines.length >= 2;
}

test('AC1: built rss.xml parses and item count equals published post count', { skip: !existsSync(join(dist, 'rss.xml')) && 'no dist build — run pnpm --filter site build first' }, () => {
  const posts = publishedPostsIn(join(siteRoot, 'src', 'content', 'blog'));
  const { channel, items } = parseRss(join(dist, 'rss.xml'));
  assert.equal(items.length, posts.length, 'rss item count != published post count');
  const channelLink = String(channel.link ?? '');
  assert.ok(channelLink.startsWith(`${ORIGIN}${base}`), `channel link ${channelLink} must carry origin + base ${ORIGIN}${base}`);
  for (const item of items) {
    assert.ok(String(item.link).startsWith(`${ORIGIN}${base}blog/`), `item link ${item.link} must carry origin + base`);
  }
  if (posts.length === 0) {
    assert.ok(!existsSync(join(dist, 'blog', 'index.html')), 'AC3: 0 published posts but dist/blog/index.html exists');
  }
});

test('AC3 dev parity: empty states are dev-only; production omission branch stays', () => {
  // The page gate serves the dev server, where /blog/ returned 404 at 0 posts
  // (CONSOLE/NETWORK FAIL) even though AC3 correctly omits the route from
  // production builds. The catch-all now renders empty index/changelog
  // states only when import.meta.env.DEV (false in `astro build`); deleting
  // either branch breaks this test. Live dev behaviour is asserted by the
  // ui-floor selfcheck on /blog/, production omission by the temp builds.
  const route = readFileSync(join(siteRoot, 'src', 'pages', 'blog', '[...slug].astro'), 'utf8');
  assert.ok(route.includes('if (!import.meta.env.DEV) return [];'), 'AC3: production build must still omit /blog/ at 0 posts');
  assert.ok(route.includes('No posts published yet.'), 'dev empty state for the index missing');
  assert.ok(route.includes('No releases yet.'), 'dev empty state for the changelog missing');
});

test('blog-slugs: reserved slug and changelog version guards fail closed naming the file', () => {
  assert.throws(() => assertNoReservedBlogSlug(['hello', 'changelog']), /src\/content\/blog\/changelog\.md/);
  assert.doesNotThrow(() => assertNoReservedBlogSlug(['hello', 'release-notes']));
  assert.doesNotThrow(() => assertChangelogVersion('src/content/changelog/v0.1.0.md', 'v0.1.0'));
  assert.throws(() => assertChangelogVersion('src/content/changelog/v0.2.0.md', 'v0.1.0'), /src\/content\/changelog\/v0\.2\.0\.md/);
  assert.equal(isoDate(new Date('2026-01-02T00:00:00Z')), '2026-01-02');
  assert.throws(() => isoDate(new Date('not-a-date')), /invalid date/);
  assert.throws(() => isoDate('2026-01-02'), /invalid date/);
});

test('AC4 detector: MISS-on-both fixtures detected, PASS/single-MISS/empty not', () => {
  assert.equal(benchmarkMissedOnBoth('Benchmark verdict: MISS on both arms'), true);
  assert.equal(benchmarkMissedOnBoth('# Benchmark gate\n| arm | verdict |\n| a | MISS |\n| b | MISS |'), true);
  assert.equal(benchmarkMissedOnBoth('Benchmark verdict: PASS'), false);
  assert.equal(benchmarkMissedOnBoth('# Benchmark gate\n| a | MISS |\n| b | PASS |'), false);
  assert.equal(benchmarkMissedOnBoth('Unrelated gate\n| a | MISS |\n| b | MISS |'), false);
  assert.equal(benchmarkMissedOnBoth(''), false);
});

test('AC4: negative-benchmark post required only if a gate says MISS on both', (t) => {
  const gatesDir = join(repoRoot, 'docs', 'gates');
  const gateFiles = existsSync(gatesDir)
    ? readdirSync(gatesDir).filter((f) => f.endsWith('.md')).map((f) => join(gatesDir, f))
    : [];
  const missed = gateFiles.filter((f) => benchmarkMissedOnBoth(readFileSync(f, 'utf8')));
  if (missed.length === 0) {
    t.diagnostic('AC4: no docs/gates/ benchmark file says MISS on both (no benchmark gate file present) — check passes vacuously; a negative-benchmark post is not required yet.');
    return;
  }
  const posts = publishedPostsIn(join(siteRoot, 'src', 'content', 'blog'));
  const draftOrPublished = readdirSync(join(siteRoot, 'src', 'content', 'blog')).filter((f) => f.endsWith('.md'));
  const bodies = draftOrPublished.map((f) => readFileSync(join(siteRoot, 'src', 'content', 'blog', f), 'utf8'));
  assert.ok(
    bodies.some((b) => /negative/i.test(b) && /benchmark/i.test(b) && /\d/.test(b)),
    `gate file(s) ${missed.join(', ')} say MISS on both but no blog post with the negative benchmark numbers exists in src/content/blog/ (published: ${posts.length})`,
  );
});

test('AC2 script: release-body renders changelog body, fails closed on bad input', () => {
  const script = join(siteRoot, 'scripts', 'release-body.mjs');
  const tmp = mkdtempSync(join(repoRoot, '.tmp-release-body-'));
  try {
    const file = join(tmp, 'v1.2.3.md');
    writeFileSync(file, '---\nversion: v1.2.3\ndescription: Test release\ndate: 2026-01-03\n---\n\n- First bullet.\n- Second `code` bullet.\n');
    const ok = spawnSync(process.execPath, [script, 'v1.2.3', '--dir', tmp], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, '- First bullet.\n- Second `code` bullet.\n');

    const missing = spawnSync(process.execPath, [script, 'v9.9.9', '--dir', tmp], { encoding: 'utf8' });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /not found: .*v9\.9\.9\.md/);
    assert.equal(missing.stdout, '');

    const traversal = spawnSync(process.execPath, [script, '../v1.2.3', '--dir', tmp], { encoding: 'utf8' });
    assert.notEqual(traversal.status, 0);
    assert.match(traversal.stderr, /invalid version/);

    const noArg = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(noArg.status, 2);
    assert.match(noArg.stderr, /usage:/);

    writeFileSync(join(tmp, 'v1.2.4.md'), '- No frontmatter here.\n');
    const noFm = spawnSync(process.execPath, [script, 'v1.2.4', '--dir', tmp], { encoding: 'utf8' });
    assert.notEqual(noFm.status, 0);
    assert.match(noFm.stderr, /missing frontmatter/);
    assert.equal(noFm.stdout, '');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

function copySiteTo(tmp) {
  const tmpSite = join(tmp, 'site');
  cpSync(siteRoot, tmpSite, {
    recursive: true,
    filter: (src) => {
      const rel = relative(siteRoot, src);
      if (!rel) return true;
      const [head] = rel.split('/');
      return !['node_modules', 'dist', '.astro'].includes(head);
    },
  });
  symlinkSync(join(siteRoot, 'node_modules'), join(tmpSite, 'node_modules'), 'dir');
  symlinkSync(join(repoRoot, 'packages'), join(tmp, 'packages'), 'dir');
  // E06-S03: the baked-proof stamp gate reads skott.toml, the
  // workspace version and proofs/ at the temp repo root — stage
  // them so temp builds exercise the same gate as production.
  cpSync(join(repoRoot, 'skott.toml'), join(tmp, 'skott.toml'));
  cpSync(join(repoRoot, 'package.json'), join(tmp, 'package.json'));
  cpSync(join(repoRoot, 'proofs'), join(tmp, 'proofs'), { recursive: true });
  return tmpSite;
}

function buildSite(tmpSite) {
  execFileSync(process.execPath, [join(tmpSite, 'node_modules', 'astro', 'bin', 'astro.mjs'), 'build'], {
    cwd: tmpSite,
    env: { ...process.env, SITE_BASE: base, SITE_URL: ORIGIN },
    timeout: 300_000,
    stdio: 'pipe',
  });
  return join(tmpSite, 'dist');
}

const CHANGELOG_BODY = '- Fixture bullet one shipped.\n- Fixture bullet two with `skott check`.\n';

test('AC3+AC1+AC2: temp builds — 0 posts omits /blog/, fixture posts render newest-first with RSS + changelog diff', () => {
  const tmp = mkdtempSync(join(repoRoot, '.tmp-blog-ac-'));
  try {
    const tmpSite = copySiteTo(tmp);

    // Build A: the real tree (0 published posts) -> no /blog/ route, empty feed.
    const distA = buildSite(tmpSite);
    assert.ok(!existsSync(join(distA, 'blog', 'index.html')), 'AC3: 0 posts must omit dist/blog/index.html');
    assert.ok(!existsSync(join(distA, 'blog', 'changelog', 'index.html')), 'AC3: 0 posts must omit the changelog route');
    const feedA = parseRss(join(distA, 'rss.xml'));
    assert.equal(feedA.items.length, 0, 'AC1: feed must have 0 items at 0 posts');

    // Fixture content in the temp copy only (never in the real tree).
    const blogDir = join(tmpSite, 'src', 'content', 'blog');
    const changelogDir = join(tmpSite, 'src', 'content', 'changelog');
    writeFileSync(join(blogDir, 'newer-fixture-post.md'), '---\ntitle: Newer fixture post\ndescription: The newer fixture excerpt.\ndate: 2026-01-02\ntype: Post\n---\n\nNewer body.\n');
    writeFileSync(join(blogDir, 'older-fixture-post.md'), '---\ntitle: Older fixture post\ndescription: The older fixture excerpt.\ndate: 2025-12-31\ntype: Release\nversion: v0.1.0\n---\n\n## Fixture heading\n\nOlder body.\n');
    writeFileSync(join(blogDir, 'draft-fixture-post.md'), '---\ntitle: Draft fixture post\ndescription: Must never render.\ndate: 2028-01-01\ntype: Post\ndraft: true\n---\n\nDraft body.\n');
    const changelogFile = join(changelogDir, 'v0.1.0.md');
    writeFileSync(changelogFile, `---\nversion: v0.1.0\ndescription: Fixture release\ndate: 2026-01-03\n---\n\n${CHANGELOG_BODY}`);

    // Build B: >=1 published post -> routes exist, newest first, drafts out.
    const distB = buildSite(tmpSite);
    const indexHtml = readFileSync(join(distB, 'blog', 'index.html'), 'utf8');
    const newerAt = indexHtml.indexOf('Newer fixture post');
    const olderAt = indexHtml.indexOf('Older fixture post');
    assert.ok(newerAt >= 0 && olderAt >= 0, 'AC1: both fixture post titles must list on /blog/');
    assert.ok(newerAt < olderAt, 'AC1: posts must list newest first');
    assert.ok(indexHtml.includes('2026-01-02') && indexHtml.includes('2025-12-31'), 'AC1: post dates must render on /blog/');
    assert.ok(!indexHtml.includes('Draft fixture post'), 'AC3: draft post must not render');
    assert.ok(!existsSync(join(distB, 'blog', 'draft-fixture-post', 'index.html')), 'AC3: draft post route must not exist');
    assert.ok(indexHtml.includes(`${base}rss.xml`), 'RSS href must carry SITE_BASE');
    assert.ok(indexHtml.includes(`${base}blog/newer-fixture-post/`), 'post href must carry SITE_BASE');

    const feedB = parseRss(join(distB, 'rss.xml'));
    assert.equal(feedB.items.length, 2, 'AC1: rss item count must equal published (non-draft) post count');
    assert.match(String(feedB.items[0].link), new RegExp(`${ORIGIN}${base}blog/newer-fixture-post/$`));
    assert.match(String(feedB.items[1].link), new RegExp(`${ORIGIN}${base}blog/older-fixture-post/$`));
    assert.ok(
      new Date(feedB.items[0].pubDate).getTime() > new Date(feedB.items[1].pubDate).getTime(),
      'AC1: rss items must be newest first',
    );

    // AC2: diff the two renderings of the one release file — the script's
    // GitHub Release body vs the built /blog/changelog/ entry text.
    const body = execFileSync(process.execPath, [join(tmpSite, 'scripts', 'release-body.mjs'), 'v0.1.0'], { encoding: 'utf8' });
    assert.equal(body, CHANGELOG_BODY, 'AC2: release-body output must equal the changelog file body (frontmatter stripped)');
    const changelogHtml = readFileSync(join(distB, 'blog', 'changelog', 'index.html'), 'utf8');
    const changelogText = changelogHtml.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').replace(/ ([.,;:])/g, '$1');
    for (const line of CHANGELOG_BODY.split('\n').filter(Boolean)) {
      const text = line.replace(/^-\s*/, '').replace(/`/g, '').trim();
      assert.ok(changelogText.includes(text), `AC2: changelog page must contain release bullet "${text}"`);
    }
    assert.ok(changelogText.includes('v0.1.0') && changelogText.includes('2026-01-03'), 'AC2: changelog entry must show version + date');
    assert.ok(changelogHtml.includes('https://github.com/skott-lang/skott-lang/releases/tag/v0.1.0'), 'AC2: changelog entry must link the GitHub release');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

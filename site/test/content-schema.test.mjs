// E06-S01 AC1/AC2 (E06-S02): a content entry missing a required frontmatter
// field (title) fails the build naming the file. Runs against a temp copy of
// the site (node_modules and packages/ symlinked read-only) so the real tree
// is never dirtied; the temp copy is removed in `finally`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteRoot, '..');

test('AC1: docs entry without required title fails the build naming the file', () => {
  const tmp = mkdtempSync(join(repoRoot, '.tmp-ac1-'));
  try {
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
    // E06-S03: stage the stamp-gate inputs at the temp repo root so
    // the schema failure (not a gate failure) fails this build.
    cpSync(join(repoRoot, 'skott.toml'), join(tmp, 'skott.toml'));
    cpSync(join(repoRoot, 'package.json'), join(tmp, 'package.json'));
    cpSync(join(repoRoot, 'proofs'), join(tmp, 'proofs'), { recursive: true });

    const entry = join(tmpSite, 'src', 'content', 'docs', 'getting-started.md');
    const broken = readFileSync(entry, 'utf8').replace(/^title:.*\n/m, '');
    assert.ok(!/^title:/m.test(broken), 'fixture setup failed: title still present');
    writeFileSync(entry, broken);

    let thrown;
    try {
      execFileSync(
        process.execPath,
        [join(tmpSite, 'node_modules', 'astro', 'bin', 'astro.mjs'), 'build'],
        { cwd: tmpSite, env: { ...process.env, SITE_BASE: '/' }, timeout: 300_000 },
      );
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown, 'build unexpectedly succeeded without a title');
    const output = `${thrown.stdout?.toString() ?? ''}\n${thrown.stderr?.toString() ?? ''}\n${thrown.message ?? ''}`;
    assert.match(output, /getting-started\.md/, `build failure does not name the file:\n${output.slice(-2000)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

#!/usr/bin/env node
// Render a GitHub Release body from the changelog entry (E06-S09 AC2):
// one release markdown file — `site/src/content/changelog/<version>.md` —
// is both the GitHub Release body and the `/blog/changelog/` entry. This
// script prints the file body with frontmatter stripped, verbatim, so the
// release body and the site entry can never diverge.
//
// Usage: node scripts/release-body.mjs <version> [--dir <changelog-dir>]
// Missing file, bad version, or missing frontmatter fails closed (exit 1/2,
// message on stderr) — never emits a partial body.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Strip a leading `---` frontmatter block; throw naming the file if absent. */
export function stripFrontmatter(text, pathForError) {
  const match = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (!match) {
    throw new Error(`[release-body] ${pathForError}: missing frontmatter block; changelog entries must start with --- frontmatter`);
  }
  return text.slice(match[0].length);
}

/** Release body for a changelog file's text: frontmatter stripped, leading
 * blank lines removed, exactly one trailing newline. */
export function renderReleaseBody(text, pathForError) {
  const body = stripFrontmatter(text, pathForError).replace(/^\n+/, '');
  return `${body.replace(/\s+$/, '')}\n`;
}

function main(argv) {
  const args = argv.slice(2);
  let version;
  let dir;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--dir') {
      dir = args[i + 1];
      if (!dir) throw new Error('[release-body] --dir requires a path argument');
      i += 1;
    } else if (!version) {
      version = args[i];
    } else {
      throw new Error(`[release-body] unexpected argument: ${args[i]}`);
    }
  }
  if (!version) {
    process.stderr.write('usage: node scripts/release-body.mjs <version> [--dir <changelog-dir>]\n');
    process.exit(2);
  }
  if (!VERSION_RE.test(version)) {
    process.stderr.write(`[release-body] invalid version "${version}": expected e.g. v0.1.0 (no path separators)\n`);
    process.exit(2);
  }
  const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const changelogDir = dir ?? join(siteRoot, 'src', 'content', 'changelog');
  const file = join(changelogDir, `${version}.md`);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    process.stderr.write(`[release-body] changelog file not found: ${file}\n`);
    process.exit(1);
  }
  process.stdout.write(renderReleaseBody(text, file));
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    main(process.argv);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

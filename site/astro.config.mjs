// @ts-check
import { defineConfig } from 'astro/config';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import svelte from '@astrojs/svelte';
import tailwindcss from '@tailwindcss/vite';
import { synTheme } from './src/lib/syn-theme.mjs';
import bakedProofGate from './integrations/baked-proof-gate.mjs';
import { unified } from '@astrojs/markdown-remark';

const here = fileURLToPath(new URL('.', import.meta.url));
const skottGrammar = JSON.parse(readFileSync(join(here, '../packages/transpiler/grammar/skott.tmLanguage.json'), 'utf8'));

/** Shiki transformer (E06-S02 AC2): reads fence meta (e.g. `title=`, `bake=<id>`) and stamps it on the <pre> so article CSS/scripts can act without re-parsing. */
function fenceMetaTransformer() {
  return {
    name: 'skott-fence-meta',
    pre(node) {
      const meta = this.options.meta?.__raw?.trim();
      if (meta) node.properties.dataFenceMeta = meta;
      return node;
    },
  };
}

/** Rehype: give every markdown fence the CodeBlock header row (label + copy
 * button) so collection code blocks match component code blocks (D3: copy on
 * every block). The copy behaviour lives in ArticleSurface's script, which
 * reads the sibling <pre> text; the fence meta title comes from the Shiki
 * transformer above. */
function rehypeCodeHeaders() {
  const el = (tagName, className, children, extra = {}) => ({ type: 'element', tagName, properties: { className, ...extra }, children });
  const walk = (node) => {
    if (!node || !Array.isArray(node.children)) return;
    for (const child of [...node.children]) {
      if (child.tagName === 'pre' && !child.properties?.dataCopyHeader) {
        child.properties = { ...child.properties, dataCopyHeader: true };
        delete child.properties.dataCopyHeader; // marker is in-memory only; strip before render
        // Reused-tree guard: a previous pass already inserted this header.
        const prev = node.children[node.children.indexOf(child) - 1];
        if (prev?.tagName === 'div' && (prev.properties?.className ?? []).includes('border-b')) { walk(child); continue; }
        const meta = String(child.properties?.dataFenceMeta ?? child.properties?.dataMeta ?? '');
        const label = meta.match(/title="([^"]*)"/)?.[1] ?? 'code';
        // py-2 (not the specimen's py-1): the h-11 copy button must sit >=8px
        // from the host's top edge (EDGE-INSET floor); specimen header is h-13
        // with no py, which centres the same button at 4px.
        const header = el('div', ['flex', 'min-h-13', 'items-center', 'justify-between', 'gap-3', 'border-b', 'border-line', 'pl-5', 'pr-3', 'py-2'], [
          el('span', ['min-w-0', 'flex-1', 'font-mono', 'text-caption', 'text-ink-300'], [{ type: 'text', value: label }]),
          el('button', ['relative', 'inline-flex', 'h-11', 'min-w-[9rem]', 'items-center', 'justify-center', 'gap-1.5', 'whitespace-nowrap', 'rounded-xs', 'border', 'border-line-strong', 'bg-fill-rest', 'px-3', 'font-sans', 'text-small', 'font-semibold', 'text-ink-100', 'transition-colors', 'duration-150', 'hover:bg-fill-hover', 'active:bg-fill-active', 'focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-focus'], [{ type: 'text', value: 'Copy' }], { type: 'button', dataCopyCode: true, ariaLabel: `Copy code: ${label}` }),
        ]);
        // Mirror CodeBlock.astro: the scrolling <pre> wrapper carries
        // data-bleed (the <code> inside the padded <pre> does not), so the
        // host surface reads like the frozen figure: border + header + bleed.
        const scroller = el('div', ['astro-code-scroll', 'mr-3', 'overflow-x-auto', 'pb-1'], [child], { dataBleed: true });
        const host = el('div', ['astro-code-host'], [header, scroller]);
        node.children.splice(node.children.indexOf(child), 1, host);
      }
      walk(child);
    }
  };
  return (tree) => walk(tree);
}

/** Pagefind index (E06-S02 AC3): built after pages render, never in critical JS.
 * Index dist as-is at every SITE_BASE: stored result URLs stay site-relative
 * ("docs/..."), Pagefind prefixes its own served base in the browser, and
 * Search.astro normalises to exactly one prefix. (Staging a copy nested
 * under the base double-prefixed results: stored path already carried
 * "skott-lang/" and Pagefind prepended its script-dir base again.) */
function buildPagefind(distPath) {
  const bin = join(here, 'node_modules/.bin/pagefind');
  execFileSync(bin, ['--site', distPath], { cwd: here, stdio: 'inherit' });
}

/** F-2 build guard: mock fixture values and gallery-only sample numbers must never reach dist. */
function mockGuard(dirPath) {
  const banned = [/41k|58k|97k|124k/, /Layout sample|layout-sample/, /"mock"\s*:\s*true/];
  const offenders = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(html|xml|json|txt)$/.test(entry.name)) {
        const text = readFileSync(p, 'utf8');
        if (banned.some((re) => re.test(text))) offenders.push(p);
      }
    }
  };
  walk(dirPath);
  if (offenders.length) {
    throw new Error(`F-2 guard: mock/sample values leaked into dist:\n${offenders.join('\n')}`);
  }
}

/** Licence collection (E06-S10 AC6): copy every third-party licence file into
 * dist/licenses/ (one file per package) and the shader licence to its
 * vendored path dist/vendor/black_hole_shader/LICENSE.txt (AC5). Texts are
 * copied verbatim from node_modules / public — never hand-written. A missing
 * source fails the build (fail closed, no silent partial collection). */
function collectLicences(distPath) {
  const copies = [
    ['node_modules/@fontsource/syncopate/LICENSE', 'licenses/syncopate-LICENSE'],
    ['node_modules/@fontsource/geist-sans/LICENSE', 'licenses/geist-sans-LICENSE'],
    ['node_modules/@fontsource/geist-mono/LICENSE', 'licenses/geist-mono-LICENSE'],
    ['node_modules/@lucide/astro/LICENSE', 'licenses/lucide-LICENSE'],
    ['node_modules/pagefind/LICENSE/LICENSE', 'licenses/pagefind-LICENSE'],
    ['node_modules/pagefind/LICENSE/LICENSE-vscode-ripgrep', 'licenses/pagefind-LICENSE-vscode-ripgrep'],
    ['public/vendor/black_hole_shader/LICENSE', 'licenses/black_hole_shader-LICENSE.txt'],
    ['public/vendor/black_hole_shader/LICENSE', 'vendor/black_hole_shader/LICENSE.txt'],
    ['public/vendor/gaia_sky_map/LICENSE.md', 'licenses/gaia_sky_map-LICENSE.md'],
    ['public/stills/LICENSE.md', 'licenses/gaia_stills-LICENSE.md'],
  ];
  for (const [src, dest] of copies) {
    const from = join(here, src);
    const to = join(distPath, dest);
    if (!existsSync(from)) throw new Error(`licence collection: missing source ${src}`);
    mkdirSync(join(to, '..'), { recursive: true });
    copyFileSync(from, to);
  }
}

/** SITE_BASE (E06-S01 AC1): '/skott-lang/' on GitHub Pages, '/' for a custom domain or local dev. Normalised to leading+trailing slash. */
function siteBase() {
  const raw = (process.env.SITE_BASE ?? '/').trim();
  const withLead = raw.startsWith('/') ? raw : `/${raw}`;
  return withLead.endsWith('/') ? withLead : `${withLead}/`;
}

export default defineConfig({
  output: 'static',
  // Absolute origin for feed/canonical URLs (E06-S09 AC1). GitHub Pages
  // origin until a custom domain; SITE_URL overrides. The path part of
  // every URL still comes from `base` (SITE_BASE).
  site: (process.env.SITE_URL ?? 'https://skott-lang.github.io').replace(/\/$/, ''),
  base: siteBase(),
  // Dev toolbar is Astro chrome, not shipped UI: its tab stop has no visible
  // focus indicator and fails the a11y floor on every dev-rendered page.
  devToolbar: { enabled: false },
  integrations: [
    // Baked-proof stamp gate (E06-S03 AC9): fails the production
    // build on `astro:build:start`, before any page renders.
    bakedProofGate(),
    svelte(),
    {
      name: 'dev-only-design-system',
      hooks: {
        'astro:build:done': ({ dir }) => {
          // The /design-system gallery is dev-only: remove it from dist and
          // fail the build if it remains (PRD E06-S01 AC3).
          const target = join(dir.pathname, 'design-system');
          rmSync(target, { recursive: true, force: true });
          if (existsSync(target)) {
            throw new Error(`dev-only route leaked into dist: ${target}`);
          }
          mockGuard(dir.pathname);
          collectLicences(dir.pathname);
          buildPagefind(dir.pathname);
        },
      },
    },
  ],
  markdown: {
    processor: unified({ rehypePlugins: [rehypeCodeHeaders] }),
    syntaxHighlight: 'shiki',
    shikiConfig: {
      theme: synTheme,
      langs: [skottGrammar],
      transformers: [fenceMetaTransformer()],
      wrap: false,
    },
  },
  vite: { plugins: [tailwindcss()] },
  server: { host: '0.0.0.0', port: 4321 },
});

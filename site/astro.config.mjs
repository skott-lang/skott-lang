// @ts-check
import { defineConfig } from 'astro/config';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import svelte from '@astrojs/svelte';
import tailwindcss from '@tailwindcss/vite';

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

/** SITE_BASE (E06-S01 AC1): '/skott-lang/' on GitHub Pages, '/' for a custom domain or local dev. Normalised to leading+trailing slash. */
function siteBase() {
  const raw = (process.env.SITE_BASE ?? '/').trim();
  const withLead = raw.startsWith('/') ? raw : `/${raw}`;
  return withLead.endsWith('/') ? withLead : `${withLead}/`;
}

export default defineConfig({
  output: 'static',
  base: siteBase(),
  // Dev toolbar is Astro chrome, not shipped UI: its tab stop has no visible
  // focus indicator and fails the a11y floor on every dev-rendered page.
  devToolbar: { enabled: false },
  integrations: [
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
        },
      },
    },
  ],
  vite: { plugins: [tailwindcss()] },
  server: { host: '0.0.0.0', port: 4321 },
});

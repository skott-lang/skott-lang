// @ts-check
import { defineConfig } from 'astro/config';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import svelte from '@astrojs/svelte';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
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
        },
      },
    },
  ],
  vite: { plugins: [tailwindcss()] },
  server: { host: '0.0.0.0', port: 4321 },
});

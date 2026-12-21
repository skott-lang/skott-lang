import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

/**
 * Content collections (E06-S02 AC1, E06-S09 changelog). A missing required field fails the build
 * naming the entry file (Astro reports the path). Unknown extra fields are
 * stripped by zod's default object behaviour; `draft` entries are excluded
 * from every route (empty sections are omitted, never stubbed — AC5).
 */
const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    group: z.string().min(1),
    order: z.number().int(),
    draft: z.boolean().optional().default(false),
  }),
});

const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    date: z.coerce.date(),
    type: z.enum(['Release', 'Post']).default('Post'),
    version: z.string().optional(),
    draft: z.boolean().optional().default(false),
  }),
});

/**
 * Changelog entries (E06-S09 AC2): one file per release at
 * `src/content/changelog/<version>.md`. The same file is the GitHub
 * Release body (rendered by `scripts/release-body.mjs`, frontmatter
 * stripped) and the `/blog/changelog/` entry; `version` must match the
 * filename stem. Drafts are omitted from every route.
 */
const changelog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/changelog' }),
  schema: z.object({
    version: z.string().min(1),
    description: z.string().min(1),
    date: z.coerce.date(),
    draft: z.boolean().optional().default(false),
  }),
});

const benchmark = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/benchmark' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    order: z.number().int().optional().default(0),
    draft: z.boolean().optional().default(false),
  }),
});

const tools = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/tools' }),
  schema: z.object({
    title: z.string().min(1),
    description: z.string().min(1),
    tier: z.enum(['read-only', 'sandboxed-run', 'project-write']),
    shipped: z.boolean().optional().default(true),
  }),
});

export const collections = { docs, blog, changelog, benchmark, tools };

// RSS feed (E06-S09 AC1): one item per published post, newest first.
// `site` carries the origin plus SITE_BASE (Astro `base`), and item links
// are relative to it, so every link in the feed carries the base prefix at
// both `/` and `/skott-lang/` builds. SITE_URL overrides the origin for a
// future custom domain.
import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getPublishedPosts } from '../data';

export async function GET(context: APIContext) {
  const posts = await getPublishedPosts();
  const origin = context.site?.origin ?? 'https://skott-lang.github.io';
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  return rss({
    title: 'Skott blog',
    description: 'Releases and progress from the Skott project.',
    site: `${origin}${base}`,
    items: posts.map((post) => ({
      title: post.data.title,
      description: post.data.description,
      // Relative to `site` above (no leading slash) so the base prefix is kept.
      link: `blog/${post.id}/`,
      pubDate: post.data.date,
    })),
  });
}

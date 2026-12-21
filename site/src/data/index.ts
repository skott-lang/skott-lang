// THE MOCK seam (E06 milestone). Every route/component imports data ONLY from here.
// Each getter body is a MOCK stand-in: Phase 2 (hydration) replaces the fixture
// import behind the same typed getter without touching route code.
//   // MOCK: E06-S0x replaces this import

import { getCollection, type CollectionEntry } from 'astro:content';
import { assertChangelogVersion, assertNoReservedBlogSlug } from '../lib/blog-slugs.mjs';

import {
  navItems as navFixture,
  footerLinks as footerFixture,
  install,
  type NavItem,
  type FooterLink,
} from './fixtures/site';
import { tools as toolsFixture, type Tool } from './fixtures/tools';
import { duties as dutiesFixture, type Duty } from './fixtures/duties';
import { benchResults as benchFixture, benchArms, type BenchResults } from './fixtures/bench';
import {
  bakedProofs as proofsFixture,
  proofSamples as samplesFixture,
  proofFieldStatements,
  depositStatement,
  type BakedProof,
  type ProofSample,
} from './fixtures/proofs';
import { credits as creditsFixture, type Credit } from './fixtures/about';

export type { NavItem, FooterLink, Tool, Duty, BenchResults, BakedProof, ProofSample, Credit };

/** Published blog/changelog entries (E06-S09): real content collections, drafts omitted. */
export type BlogPost = CollectionEntry<'blog'>;
export type ChangelogEntry = CollectionEntry<'changelog'>;
// Docs pages no longer pass through this seam: they render from the `docs`
// content collection (src/content.config.ts, E06-S02 AC1).
export { install, benchArms, proofFieldStatements, depositStatement };

/** Prefix a logical path with the Astro base ('' at the default root base). External URLs pass through. */
const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
export function withBase(path: string): string {
  if (/^(https?:)?\/\//.test(path) || path.startsWith('#')) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Published posts, newest first (E06-S09 AC1/AC3). Drafts omitted; a
 * reserved-slug entry (`changelog`) fails the build naming the file. */
export async function getPublishedPosts(): Promise<BlogPost[]> {
  const posts = await getCollection('blog', ({ data }) => !data.draft);
  assertNoReservedBlogSlug(posts.map((p) => p.id));
  return posts.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

/** Published changelog entries, newest first (E06-S09 AC2). Each entry's
 * frontmatter version must equal its filename stem or the build fails. */
export async function getPublishedChangelog(): Promise<ChangelogEntry[]> {
  const entries = await getCollection('changelog', ({ data }) => !data.draft);
  for (const e of entries) assertChangelogVersion(e.filePath ?? e.id, e.data.version);
  return entries.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

/** True when at least one published blog post exists; gates /blog/* routes
 * and nav/footer Blog items (E06-S09 AC3: 0 posts -> no /blog/ route, no nav item). */
export async function getHasPosts(): Promise<boolean> {
  return (await getPublishedPosts()).length > 0;
}

export async function getNavItems(): Promise<NavItem[]> {
  const hasPosts = await getHasPosts();
  const items = navFixture.filter((i) => i.key !== 'blog' || hasPosts);
  return items.map((i) => ({ ...i, href: i.external ? i.href : withBase(i.href) }));
}

export async function getFooterLinks(): Promise<FooterLink[]> {
  const hasPosts = await getHasPosts();
  const links = footerFixture.filter((l) => l.label !== 'Blog' || hasPosts);
  return links.map((l) => ({ ...l, href: l.external ? l.href : withBase(l.href) }));
}

export function getTools(): Tool[] {
  // MOCK: E06-S08 replaces this import (tools/list from packages/protocol)
  return toolsFixture.filter((t) => t.shipped);
}

export function getDuties(): Duty[] {
  // MOCK: E04 replaces this import (gate verdicts)
  return dutiesFixture;
}

export function getBenchResults(): BenchResults | null {
  // MOCK: E05 replaces this import (bench/results.json)
  return benchFixture;
}

export function getProofSample(id: string): ProofSample {
  // MOCK: E06-S03 replaces this import (bakedProofs.json)
  const sample = samplesFixture.find((s) => s.id === id);
  if (!sample) throw new Error(`[data.getProofSample] unknown sample: ${id}`);
  return sample;
}

/** Tick statements for a sample: line index -> statement text (proofs lookup by id). */
export function getSampleTicks(sample: ProofSample): Record<number, string> {
  const byId = new Map(proofsFixture.map((p) => [p.id, p] as const));
  const out: Record<number, string> = {};
  for (const [line, proofId] of Object.entries(sample.ticks)) {
    const proof = byId.get(proofId);
    if (!proof) throw new Error(`[data.getSampleTicks] unknown proof id: ${proofId}`);
    out[Number(line)] = proof.statement;
  }
  return out;
}

export function getProof(id: string): BakedProof | undefined {
  return proofsFixture.find((p) => p.id === id);
}

export function getCredits(): Credit[] {
  // MOCK: E06-S10 replaces this import (licence collection)
  return creditsFixture;
}

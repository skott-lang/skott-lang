// THE MOCK seam (E06 milestone). Every route/component imports data ONLY from here.
// Each getter body is a MOCK stand-in: Phase 2 (hydration) replaces the fixture
// import behind the same typed getter without touching route code.
//   // MOCK: E06-S0x replaces this import

import {
  navItems as navFixture,
  footerLinks as footerFixture,
  install,
  type NavItem,
  type FooterLink,
} from './fixtures/site';
import { posts as postsFixture, changelog as changelogFixture, type Post, type ChangelogEntry } from './fixtures/blog';
import { tools as toolsFixture, type Tool } from './fixtures/tools';
import { duties as dutiesFixture, type Duty } from './fixtures/duties';
import { benchResults as benchFixture, benchArms, type BenchResults } from './fixtures/bench';
import { docs as docsFixture, type DocPage, type Block } from './fixtures/docs';
import { grammarRows as grammarFixture, type GrammarRow } from './fixtures/grammar';
import {
  bakedProofs as proofsFixture,
  proofSamples as samplesFixture,
  proofFieldStatements,
  depositStatement,
  type BakedProof,
  type ProofSample,
} from './fixtures/proofs';
import { credits as creditsFixture, type Credit } from './fixtures/about';

export type { NavItem, FooterLink, Tool, Duty, BenchResults, DocPage, Block, GrammarRow, BakedProof, ProofSample, Post, ChangelogEntry, Credit };
export { install, benchArms, proofFieldStatements, depositStatement };

/** Prefix a logical path with the Astro base ('' at the default root base). External URLs pass through. */
const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
export function withBase(path: string): string {
  if (/^(https?:)?\/\//.test(path) || path.startsWith('#')) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** True when at least one blog post exists; gates /blog/* routes and nav/footer Blog items. */
export function getHasPosts(): boolean {
  // MOCK: E06-S09 replaces this import
  return postsFixture.length > 0;
}

export function getNavItems(): NavItem[] {
  // MOCK: E06-S02 replaces this import
  const items = navFixture.filter((i) => i.key !== 'blog' || getHasPosts());
  return items.map((i) => ({ ...i, href: i.external ? i.href : withBase(i.href) }));
}

export function getFooterLinks(): FooterLink[] {
  // MOCK: E06-S02 replaces this import
  const links = footerFixture.filter((l) => l.label !== 'Blog' || getHasPosts());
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

export function getDocs(): DocPage[] {
  // MOCK: E06-S06 replaces this import (docs collection)
  // Fixture prose links are written root-relative; rebase them under SITE_BASE here (the seam).
  return [...docsFixture]
    .sort((a, b) => a.order - b.order)
    .map((d) => ({
      ...d,
      blocks: d.blocks.map((b) =>
        'html' in b && typeof b.html === 'string'
          ? { ...b, html: b.html.replace(/href="\//g, `href="${base}/`) }
          : b,
      ),
    }));
}

export function getDoc(slug: string): DocPage | undefined {
  return getDocs().find((d) => d.slug === slug);
}

export function getGrammarRows(): GrammarRow[] {
  // MOCK: E06-S06 replaces this import (grammar coverage table)
  return grammarFixture;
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

export function getPosts(): Post[] {
  // MOCK: E06-S09 replaces this import (blog collection)
  return [...postsFixture].sort((a, b) => b.date.localeCompare(a.date));
}

export function getPost(slug: string): Post | undefined {
  if (slug === 'changelog') return undefined; // reserved slug
  return postsFixture.find((p) => p.slug === slug);
}

export function getChangelog(): ChangelogEntry[] {
  // MOCK: E06-S09 replaces this import
  return [...changelogFixture].sort((a, b) => b.date.localeCompare(a.date));
}

export function getCredits(): Credit[] {
  // MOCK: E06-S10 replaces this import (licence collection)
  return creditsFixture;
}

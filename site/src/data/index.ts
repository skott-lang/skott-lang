// THE data seam (E06 milestone). Every route/component imports data ONLY from here.
// Remaining MOCK getters are stand-ins replaced story by story behind the same
// typed getter; getTools/getDuties are real (generated tools/list snapshot and
// the E04 duty-verdict file, fail-closed when absent).

import { getCollection, type CollectionEntry } from 'astro:content';
import { assertChangelogVersion, assertNoReservedBlogSlug } from '../lib/blog-slugs.mjs';

import {
  navItems as navFixture,
  footerLinks as footerFixture,
  install,
  type NavItem,
  type FooterLink,
} from './fixtures/site';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDuties, dutyIntroText, type ResolvedDuty } from '../lib/duty-verdicts.mjs';
import { parseGeneratedTools } from '../lib/generated-tools.mjs';

export { dutyIntroText };
import {
  parseBenchResults,
  parseBenchManifest,
  aggregateArms,
  distinctSorted,
  formatInt,
  formatWallMs,
  formatCpuSeconds,
  BENCH_ARM_ORDER,
  type BenchResults,
  type BenchManifestFacts,
  type BenchArmAggregate,
} from '../lib/bench-results.mjs';

export { aggregateArms, distinctSorted, formatInt, formatWallMs, formatCpuSeconds, BENCH_ARM_ORDER };
export type { BenchResults, BenchManifestFacts, BenchArmAggregate };
import {
  bakedProofs as proofsFixture,
  proofSamples as samplesFixture,
  proofFieldStatements,
  depositStatement,
  type BakedProof,
  type ProofSample,
} from './fixtures/proofs';
import { credits as creditsFixture, type Credit } from './fixtures/about';

export type { NavItem, FooterLink, BakedProof, ProofSample, Credit };

/** One shipped MCP tool, from the generated server `tools/list` snapshot. */
export interface Tool {
  name: string;
  purpose: string;
  tier: 'Read-only' | 'Sandboxed run' | 'Project write';
  protocolTier: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  schemaIn: string;
  schemaOut: string;
}

/** One Jeeves duty with its gate-verdict label (resolved fail-closed). */
export type Duty = ResolvedDuty;

/** Published blog/changelog entries (E06-S09): real content collections, drafts omitted. */
export type BlogPost = CollectionEntry<'blog'>;
export type ChangelogEntry = CollectionEntry<'changelog'>;
// Docs pages no longer pass through this seam: they render from the `docs`
// content collection (src/content.config.ts, E06-S02 AC1).
export { install, proofFieldStatements, depositStatement };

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

/** Read the first existing candidate path (cwd is `site/` under pnpm, repo root otherwise); null when none exists. */
function readFirstExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, 'utf8');
    } catch {
      // try the next candidate; callers fail closed on null
    }
  }
  return null;
}

const TOOLS_GENERATED_CANDIDATES = [
  join(process.cwd(), 'src/data/generated/tools.json'),
  join(process.cwd(), 'site/src/data/generated/tools.json'),
];
const DUTY_VERDICTS_CANDIDATES = [
  join(process.cwd(), '../docs/gates/E04-duty-verdicts.json'),
  join(process.cwd(), 'docs/gates/E04-duty-verdicts.json'),
];
const BENCH_RESULTS_CANDIDATES = [
  join(process.cwd(), '../bench/results.json'),
  join(process.cwd(), 'bench/results.json'),
];
const BENCH_MANIFEST_CANDIDATES = [
  join(process.cwd(), '../bench/manifest.json'),
  join(process.cwd(), 'bench/manifest.json'),
];

/**
 * Shipped MCP tools (E06-S08 AC1/AC5): read from the generated
 * `site/src/data/generated/tools.json` snapshot of the real server's
 * `tools/list` (written by `scripts/gen-tools.ts`, drift-checked at
 * build). Only tools the server lists appear here, so an unshipped
 * tool (e.g. `skott_translate` before E08) is never shown. A missing
 * or malformed snapshot fails the build naming the file — never a
 * silent empty list.
 */
export function getTools(): Tool[] {
  // Missing/malformed snapshot throws a named error from
  // `lib/generated-tools.mjs` (unit-tested in site/test).
  return parseGeneratedTools(readFirstExisting(TOOLS_GENERATED_CANDIDATES)) as Tool[];
}

/**
 * Jeeves duties (E06-S08 AC4): labels resolved from
 * `docs/gates/E04-duty-verdicts.json` when present; an absent file or
 * a duty missing from it resolves to "not yet proven" (fail closed,
 * see `lib/duty-verdicts.mjs`).
 */
export function getDuties(): Duty[] {
  return resolveDuties(readFirstExisting(DUTY_VERDICTS_CANDIDATES));
}

/**
 * Benchmark results (E06-S07 AC1/AC2): `bench/results.json` read at build
 * and validated fail-closed by `lib/bench-results.mjs` (mirrors the
 * protocol BenchReportSchema). Absent file = null (first run pending);
 * a present but malformed file throws, failing the build.
 */
export function getBenchResults(): BenchResults | null {
  return parseBenchResults(readFirstExisting(BENCH_RESULTS_CANDIDATES));
}

/**
 * Method facts from `bench/manifest.json` (hosts, pin versions) for the
 * pending state and as fallback when no results file exists yet.
 * Absent = null; malformed = throws (fail closed). Paths are never kept.
 */
export function getBenchManifest(): BenchManifestFacts | null {
  return parseBenchManifest(readFirstExisting(BENCH_MANIFEST_CANDIDATES));
}

export function getProofSample(id: string): ProofSample {
  // MOCK: E06-S03 replaces this import (bakedProofs.json)
  const sample = samplesFixture.find((s) => s.id === id);
  if (!sample) throw new Error(`[data.getProofSample] unknown sample: ${id}`);
  return sample;
}

/**
 * Tick records for a sample: line index -> statement + status + rev7/date
 * (proofs lookup by id). Rev/date ride along so every live tick popover
 * carries "proved with Rattle <rev7>, <date>" (E06-S04 AC2) — dropping
 * them here silently unstamps every consumer (Home hero, gallery).
 * No rtHref yet: fixture proofs are mocks with no generated .rt; the
 * base-prefixed /proofs/<id>.rt link lands when the real bake replaces
 * the fixture (E06-S05 AC13), recorded here rather than fabricated.
 */
export function getSampleTicks(sample: ProofSample): Record<number, { statement: string; status: 'proved' | 'failed'; rev7?: string; date?: string }> {
  const byId = new Map(proofsFixture.map((p) => [p.id, p] as const));
  const out: Record<number, { statement: string; status: 'proved' | 'failed'; rev7?: string; date?: string }> = {};
  for (const [line, proofId] of Object.entries(sample.ticks)) {
    const proof = byId.get(proofId);
    if (!proof) throw new Error(`[data.getSampleTicks] unknown proof id: ${proofId}`);
    out[Number(line)] = { statement: proof.statement, status: proof.status, rev7: proof.rev7, date: proof.date };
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

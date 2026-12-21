import type { APIRoute } from 'astro';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBakedProof } from '../../lib/proof-ticks.mjs';

/**
 * Serves the generated `.rt` for a baked proof at `<base>proofs/<id>.rt`
 * (E06-S04 AC2 popover link). Static builds prerender one file per
 * committed proof; dev reads the same `proofs/` directory live. A
 * missing proof denies with 404 — never an empty 200.
 */
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function proofsDir(): string | null {
  for (const candidate of [join(process.cwd(), '../proofs'), join(process.cwd(), 'proofs')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function listProofIds(): string[] {
  const dir = proofsDir();
  if (!dir) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .filter((id) => ID_RE.test(id))
    .sort();
}

export function getStaticPaths() {
  return listProofIds().map((id) => ({ params: { id } }));
}

export const GET: APIRoute = ({ params }) => {
  const id = params.id ?? '';
  if (!ID_RE.test(id)) return new Response('not found', { status: 404 });
  const dir = proofsDir();
  // Only ids with a committed BakedProof are served.
  if (!dir || !readBakedProof(join(dir, '..'), id)) return new Response('not found', { status: 404 });
  const path = join(dir, `${id}.rt`);
  if (!existsSync(path)) return new Response('not found', { status: 404 });
  return new Response(readFileSync(path), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
};

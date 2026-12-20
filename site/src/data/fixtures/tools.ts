// MOCK seam fixture — MCP tool catalogue (stand-in for `tools/list`, E06-S08).
// skott_translate is not shipped yet (E08) and is filtered out by the seam getter.

export type ToolTier = 'Read-only' | 'Sandboxed run' | 'Project write';

export interface Tool {
  name: string;
  purpose: string;
  tier: ToolTier;
  schemaIn: string;
  schemaOut: string;
  shipped: boolean;
  mock: true;
}

const obj = (properties: Record<string, string>, required: string[] = []): string =>
  JSON.stringify({ type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([k, t]) => [k, { type: t }])), ...(required.length ? { required } : {}) }, null, 2);

export const tools: Tool[] = [
  { name: 'skott_check', purpose: 'Run the checker and return proved claims.', tier: 'Sandboxed run', shipped: true, mock: true, schemaIn: obj({ path: 'string' }, ['path']), schemaOut: obj({ proved: 'array', diagnostics: 'array' }) },
  { name: 'skott_build', purpose: 'Build the lowered .rt target.', tier: 'Sandboxed run', shipped: true, mock: true, schemaIn: obj({ path: 'string' }, ['path']), schemaOut: obj({ target: 'string', bytes: 'integer' }) },
  { name: 'skott_get_job', purpose: 'Fetch a background proof job by id.', tier: 'Read-only', shipped: true, mock: true, schemaIn: obj({ jobId: 'string' }, ['jobId']), schemaOut: obj({ status: 'string', proved: 'integer', failed: 'integer' }) },
  { name: 'skott_lookup_contract', purpose: 'Look up a contract by name.', tier: 'Read-only', shipped: true, mock: true, schemaIn: obj({ name: 'string' }, ['name']), schemaOut: obj({ statement: 'string', checker: 'string', rev7: 'string' }) },
  { name: 'skott_lookup_lemma', purpose: 'Look up a lemma by name.', tier: 'Read-only', shipped: true, mock: true, schemaIn: obj({ name: 'string' }, ['name']), schemaOut: obj({ statement: 'string', checker: 'string', rev7: 'string' }) },
  { name: 'skott_pending_proofs', purpose: 'Pending-proof summary for the project.', tier: 'Read-only', shipped: true, mock: true, schemaIn: obj({ path: 'string' }, ['path']), schemaOut: obj({ pending: 'array', count: 'integer' }) },
  { name: 'skott_translate', purpose: 'Lower the documented TypeScript subset.', tier: 'Project write', shipped: false, mock: true, schemaIn: obj({ path: 'string' }, ['path']), schemaOut: obj({ target: 'string', unsupported: 'array' }) },
  { name: 'skott_audit_proof', purpose: 'Audit one proved statement end to end.', tier: 'Sandboxed run', shipped: true, mock: true, schemaIn: obj({ statement: 'string' }, ['statement']), schemaOut: obj({ checker: 'string', rev7: 'string', date: 'string' }) },
  { name: 'skott_explain_syntax', purpose: 'Explain a syntax construct in context.', tier: 'Read-only', shipped: true, mock: true, schemaIn: obj({ construct: 'string' }, ['construct']), schemaOut: obj({ status: 'string', notes: 'string' }) },
];

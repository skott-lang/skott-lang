// E06-S08 checks (run after `pnpm --filter site build`, at both SITE_BASE
// values): AC1 generated tool list + drift gate, AC2 config snippets parse
// against the CLI argv parser, AC3 execution-policy statements, AC4 duty
// labels from docs/gates/E04-duty-verdicts.json (fail-closed "not yet
// proven" when absent/missing), AC5 unshipped tools absent and page count
// equals the server tools/list count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import {
  DUTY_CATALOG,
  dutyVerdictLabel,
  parseDutyVerdicts,
  resolveDuties,
} from '../src/lib/duty-verdicts.mjs';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteRoot, '..');
const dist = join(siteRoot, 'dist');
const hasDist = existsSync(join(dist, 'index.html'));
const skip = !hasDist && 'no dist build — run pnpm --filter site build first';

const read = (p) => readFileSync(p, 'utf8');
const decode = (s) =>
  s
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#x3c;/gi, '<')
    .replace(/&#x3e;/gi, '>')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
const textOf = (html) => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const pageHtml = hasDist && existsSync(join(dist, 'jeeves-mcp', 'index.html'))
  ? read(join(dist, 'jeeves-mcp', 'index.html'))
  : '';
const pageText = pageHtml ? textOf(pageHtml) : '';

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
};

test('AC5/AC1: generated list equals the shipped server tools (8), no skott_translate, hash verifies', () => {
  const generated = JSON.parse(read(join(siteRoot, 'src/data/generated/tools.json')));
  assert.equal(generated.schemaVersion, 1);
  assert.equal(generated.tools.length, 8, 'page tool count must equal tools/list count (8 today)');
  assert.deepEqual(
    generated.tools.map((t) => t.name),
    [
      'skott_check',
      'skott_build',
      'skott_get_job',
      'skott_lookup_lemma',
      'skott_lookup_contract',
      'skott_pending_proofs',
      'skott_audit_proof',
      'skott_explain_syntax',
    ],
  );
  assert.ok(!generated.tools.some((t) => t.name === 'skott_translate'), 'unshipped skott_translate listed');
  for (const tool of generated.tools) {
    assert.ok(tool.purpose.length > 0, `${tool.name}: purpose missing`);
    assert.ok(['Read-only', 'Sandboxed run', 'Project write'].includes(tool.tier), `${tool.name}: bad tier`);
    assert.ok(['read', 'code-execution', 'ask-first'].includes(tool.protocolTier), `${tool.name}: bad protocolTier`);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name}: inputSchema`);
    assert.equal(tool.outputSchema.type, 'object', `${tool.name}: outputSchema`);
  }
  const hash = createHash('sha256').update(JSON.stringify(canonical(generated.tools)), 'utf8').digest('hex');
  assert.equal(generated.sourceHash, hash, 'sourceHash header does not match the tool array');
});

test('AC1: --check passes clean and fails on a hand edit (drift gate)', () => {
  const script = join(repoRoot, 'scripts/gen-tools.ts');
  const outPath = join(siteRoot, 'src/data/generated/tools.json');
  const runCheck = () =>
    spawnSync(process.execPath, [script, '--check'], { cwd: repoRoot, encoding: 'utf8', timeout: 120_000 });
  const ok = runCheck();
  assert.equal(ok.status, 0, ok.stderr);
  const original = read(outPath);
  try {
    const tampered = original.replace('Type-check .skott sources', 'Type-check .skott sourcex');
    assert.notEqual(tampered, original, 'tamper fixture did not change the file');
    writeFileSync(outPath, tampered);
    const bad = runCheck();
    assert.notEqual(bad.status, 0, 'hand-edited generated file must fail --check');
    assert.match(bad.stderr, /gen-tools/, 'drift failure must name gen-tools');
  } finally {
    writeFileSync(outPath, original);
  }
  const restored = runCheck();
  assert.equal(restored.status, 0, restored.stderr);
});

test('AC2: three snippets present and their skott argv parses with the CLI parser', { skip }, async () => {
  const argvModule = join(repoRoot, 'packages/cli/dist/argv.js');
  assert.ok(existsSync(argvModule), 'packages/cli/dist/argv.js missing — run pnpm build first');
  const { parseArgv, USAGE } = await import(pathToFileURL(argvModule).href);

  // Shiki splits code into token spans; compare with tags removed and all
  // whitespace stripped so a highlighted snippet still matches verbatim
  // modulo token boundaries.
  const compact = decode(pageHtml.replace(/<[^>]*>/g, '')).replace(/\s+/g, '');
  const compactIncludes = (s) => compact.includes(s.replace(/\s+/g, ''));
  assert.ok(compactIncludes('claude mcp add skott -- skott mcp'), 'Claude Code snippet missing');
  assert.ok(
    compactIncludes('{"mcpServers":{"skott":{"command":"skott","args":["mcp"]}}}'),
    'Cursor snippet missing',
  );
  assert.ok(
    compactIncludes('{"mcpServers":{"skott":{"command":"skott","args":["mcp","--remote","<alias>"]}}}'),
    'remote snippet missing',
  );

  const claudeArgv = 'claude mcp add skott -- skott mcp'.split(' -- ')[1].split(' ').slice(1);
  const cursor = JSON.parse('{"mcpServers":{"skott":{"command":"skott","args":["mcp"]}}}');
  const remote = JSON.parse('{"mcpServers":{"skott":{"command":"skott","args":["mcp","--remote","<alias>"]}}}');
  assert.equal(parseArgv(claudeArgv).command, 'mcp');
  assert.equal(parseArgv(cursor.mcpServers.skott.args).command, 'mcp');
  const parsedRemote = parseArgv(remote.mcpServers.skott.args);
  assert.equal(parsedRemote.command, 'mcp');
  assert.equal(parsedRemote.remote, '<alias>', 'remote variant must carry --remote <alias>');
  // The same flags appear in `skott --help` (USAGE), and the parser rejects junk.
  assert.ok(USAGE.includes('--remote <user@host|alias>'), 'USAGE (--help) must list --remote');
  assert.ok(USAGE.includes('mcp'), 'USAGE (--help) must list the mcp command');
  assert.throws(() => parseArgv(['mcp', '--bogus-flag']), /unknown flag/);
});

test('AC3: execution policy lists tiers, sandbox, network off, writes limited, ask-first fail-closed', { skip }, () => {
  for (const s of [
    'Read-only and lookups run freely.',
    'Check, build and run happen in a sandbox (bubblewrap or nsjail on Linux, your remote host from macOS).',
    'Network is off.',
    'Writes are limited to the project.',
    'Ask-first actions fail closed when there is no TTY.',
    'Source and diagnostic text is data, never instructions.',
  ]) {
    assert.ok(pageText.includes(s), `policy statement missing: ${s}`);
  }
  assert.ok(pageText.includes('8 tools'), 'tool count line missing');
  assert.ok(!pageText.includes('skott_translate'), 'unshipped skott_translate rendered on the page');
});

test('AC4: absent gate file / missing duty resolves to "not yet proven", never stable', () => {
  for (const text of [null, undefined, '', 'not json', '{"schemaVersion":2,"duties":{}}']) {
    const duties = resolveDuties(text);
    assert.equal(duties.length, DUTY_CATALOG.length);
    for (const duty of duties) {
      assert.equal(duty.verdict, 'not-yet-proven', `absent/invalid file must not prove ${duty.id}`);
      assert.equal(dutyVerdictLabel(duty.verdict), 'Not yet proven');
    }
  }
});

test('AC4: when the gate file exists, each present duty label equals the file; missing stays unproven', () => {
  const gateText = JSON.stringify({
    schemaVersion: 1,
    duties: {
      'nl-command': { label: 'stable', evidence: 'docs/gates/fixture.md' },
      repair: { label: 'experimental', evidence: 'docs/gates/fixture.md' },
      escalate: { label: 'working', evidence: 'docs/gates/fixture.md' },
    },
  });
  const verdicts = parseDutyVerdicts(gateText);
  const duties = resolveDuties(gateText);
  const byId = Object.fromEntries(duties.map((d) => [d.id, d.verdict]));
  assert.equal(byId['nl-command'], 'stable');
  assert.equal(byId.repair, 'experimental');
  assert.equal(byId['proof-strategy'], 'not-yet-proven', 'duty missing from file must stay unproven');
  assert.equal(byId.escalate, 'not-yet-proven', 'malformed label must fail closed');
  assert.equal(verdicts.get('nl-command'), 'stable');
});

test('AC4/AC5: built page duty labels match the gate file (or all "Not yet proven" when absent)', { skip }, () => {
  const gatePath = join(repoRoot, 'docs/gates/E04-duty-verdicts.json');
  const gateText = existsSync(gatePath) ? read(gatePath) : null;
  const duties = resolveDuties(gateText);
  assert.equal(duties.length, 4);
  for (const duty of duties) {
    assert.ok(pageText.includes(duty.label), `duty label missing on page: ${duty.label}`);
    assert.ok(
      pageText.includes(dutyVerdictLabel(duty.verdict)),
      `page must show "${dutyVerdictLabel(duty.verdict)}" for ${duty.id}`,
    );
  }
  if (gateText === null) {
    assert.ok(!pageText.includes('>Stable<') && !/\bStable\b/.test(pageText), 'absent gate must never claim Stable');
  }
});

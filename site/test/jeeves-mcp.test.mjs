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
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import {
  DUTY_CATALOG,
  dutyIntroText,
  dutyVerdictLabel,
  parseDutyVerdicts,
  resolveDuties,
} from '../src/lib/duty-verdicts.mjs';
import { parseGeneratedTools } from '../src/lib/generated-tools.mjs';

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

// Hermetic gen-tools fixture: a temp repo root whose scripts/gen-tools.ts
// copy, symlinked packages/ and seeded tools.json keep every mutation off
// the real tree. `node --test` runs test FILES in parallel, and the blog /
// content-schema suites copy the real site tree — mutating the real
// tools.json raced those copies (missing/malformed snapshot in temp builds).
function makeGenToolsFixture() {
  const realOutPath = join(siteRoot, 'src/data/generated/tools.json');
  const original = read(realOutPath);
  const tmp = mkdtempSync(join(repoRoot, '.tmp-gen-tools-'));
  const scriptDir = join(tmp, 'scripts');
  mkdirSync(scriptDir, { recursive: true });
  cpSync(join(repoRoot, 'scripts/gen-tools.ts'), join(scriptDir, 'gen-tools.ts'));
  symlinkSync(join(repoRoot, 'packages'), join(tmp, 'packages'), 'dir');
  for (const extra of ['skott.toml', 'package.json']) {
    const src = join(repoRoot, extra);
    if (existsSync(src)) cpSync(src, join(tmp, extra));
  }
  const outPath = join(tmp, 'site', 'src', 'data', 'generated', 'tools.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, original);
  const script = join(scriptDir, 'gen-tools.ts');
  const runCheck = () =>
    spawnSync(process.execPath, [script, '--check'], { cwd: tmp, encoding: 'utf8', timeout: 120_000 });
  const assertRealUntouched = () =>
    assert.equal(read(realOutPath), original, 'gen-tools test mutated the real tools.json');
  return { tmp, outPath, original, runCheck, assertRealUntouched };
}

test('AC1: --check passes clean and fails on a hand edit (drift gate)', () => {
  const { tmp, outPath, original, runCheck, assertRealUntouched } = makeGenToolsFixture();
  try {
    const ok = runCheck();
    assert.equal(ok.status, 0, ok.stderr);
    const tampered = original.replace('Type-check .skott sources', 'Type-check .skott sourcex');
    assert.notEqual(tampered, original, 'tamper fixture did not change the file');
    writeFileSync(outPath, tampered);
    const bad = runCheck();
    assert.notEqual(bad.status, 0, 'hand-edited generated file must fail --check');
    assert.match(bad.stderr, /gen-tools/, 'drift failure must name gen-tools');
    writeFileSync(outPath, original);
    const restored = runCheck();
    assert.equal(restored.status, 0, restored.stderr);
    assertRealUntouched();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC2: two snippets present (Claude Code + remote) and their skott argv parses with the CLI parser', { skip }, async () => {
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
    !compactIncludes('{"mcpServers":{"skott":{"command":"skott","args":["mcp"]}}}'),
    'local JSON snippet must not be offered (Cursor dropped from v1)',
  );
  assert.ok(
    compactIncludes('{"mcpServers":{"skott":{"command":"skott","args":["mcp","--remote","<alias>"]}}}'),
    'remote snippet missing',
  );

  const claudeArgv = 'claude mcp add skott -- skott mcp'.split(' -- ')[1].split(' ').slice(1);
  const remote = JSON.parse('{"mcpServers":{"skott":{"command":"skott","args":["mcp","--remote","<alias>"]}}}');
  assert.equal(parseArgv(claudeArgv).command, 'mcp');
  const parsedRemote = parseArgv(remote.mcpServers.skott.args);
  assert.equal(parsedRemote.command, 'mcp');
  assert.equal(parsedRemote.remote, '<alias>', 'remote variant must carry --remote <alias>');
  // The same flags appear in `skott --help` (USAGE), and the parser rejects junk.
  assert.ok(USAGE.includes('--remote <user@host|alias>'), 'USAGE (--help) must list --remote');
  assert.ok(USAGE.includes('mcp'), 'USAGE (--help) must list the mcp command');
  assert.throws(() => parseArgv(['mcp', '--bogus-flag']), /unknown flag/);
});

test('AC2: no Cursor product mention in built jeeves-mcp or home page (user decision: dropped from v1)', { skip }, () => {
  assert.ok(pageHtml.length > 0, 'built jeeves-mcp page missing — run build first');
  assert.doesNotMatch(pageHtml, /\bCursor\b/, 'dist/jeeves-mcp/index.html mentions Cursor');
  const homePath = join(dist, 'index.html');
  assert.ok(existsSync(homePath), 'built home page missing — run build first');
  assert.doesNotMatch(read(homePath), /\bCursor\b/, 'dist/index.html mentions Cursor');
});

test('AC3: execution policy uses the exact AC phrases, names tiers and sandbox', { skip }, () => {
  // 4 exact phrases, grepped in the built page (raw dist HTML, tags aside the
  // phrases are contiguous text nodes; pageText normalizes the same text).
  const exactPhrases = [
    'network off',
    'writes limited to the project',
    'ask-first fails closed without a TTY',
    'in a sandbox',
  ];
  for (const s of exactPhrases) {
    assert.ok(pageText.includes(s), `exact AC phrase missing from built page: ${s}`);
    assert.ok(pageHtml.includes(s), `exact AC phrase missing from dist HTML: ${s}`);
  }
  for (const s of [
    'Read-only and lookups run freely.',
    'Check, build and run happen in a sandbox (bubblewrap or nsjail on Linux, your remote host from macOS).',
    'Source and diagnostic text is data, never instructions.',
    // tiers named in the tool table
    'Read-only',
    'Sandboxed run',
    'Project write',
  ]) {
    assert.ok(pageText.includes(s), `policy/tier statement missing: ${s}`);
  }
  assert.ok(pageText.includes('8 tools'), 'tool count line missing');
  assert.ok(!pageText.includes('skott_translate'), 'unshipped skott_translate rendered on the page');
});

test('AC1 negative: getTools missing/malformed snapshot fails with a named error, not a raw throw', () => {
  // Missing snapshot (readFirstExisting -> null in data/index.ts).
  for (const absent of [null, undefined]) {
    assert.throws(
      () => parseGeneratedTools(absent),
      (error) =>
        error instanceof Error &&
        /\[data\.getTools\] generated tool list missing: site\/src\/data\/generated\/tools\.json/.test(error.message) &&
        !/ENOENT/.test(error.message),
      'missing snapshot must throw the named [data.getTools] error',
    );
  }
  // Malformed snapshot: invalid JSON keeps the parse error as cause.
  assert.throws(
    () => parseGeneratedTools('not json'),
    (error) =>
      error instanceof Error &&
      error.message === '[data.getTools] generated tool list is not valid JSON' &&
      error.cause instanceof Error,
    'malformed snapshot must throw the named [data.getTools] error with cause',
  );
  // Empty snapshot fails closed, named.
  assert.throws(
    () => parseGeneratedTools('{"tools":[]}'),
    /\[data\.getTools\] generated tool list has no tools/,
  );
  // A well-formed snapshot still parses (schema strings derived).
  const ok = parseGeneratedTools(
    JSON.stringify({ tools: [{ name: 'skott_check', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } }] }),
  );
  assert.equal(ok[0].schemaIn, '{\n  "type": "object"\n}');
});

test('AC1 negative: gen-tools --check fails named when the generated file is missing or malformed', () => {
  const { tmp, outPath, original, runCheck, assertRealUntouched } = makeGenToolsFixture();
  const backupPath = `${outPath}.bak-test`;
  try {
    // Missing generated file.
    renameSync(outPath, backupPath);
    const missing = runCheck();
    assert.notEqual(missing.status, 0, '--check must fail when tools.json is missing');
    assert.match(missing.stderr, /\[gen-tools\] generated tool list missing/, 'missing-file failure must name gen-tools');
    assert.doesNotMatch(missing.stderr, /ENOENT/, 'missing-file failure must not be a raw ENOENT throw');
    renameSync(backupPath, outPath);
    // Malformed generated file (not JSON): header-hash verify fails, named.
    writeFileSync(outPath, 'not json\n');
    const malformed = runCheck();
    assert.notEqual(malformed.status, 0, '--check must fail when tools.json is malformed');
    assert.match(malformed.stderr, /\[gen-tools\] sourceHash/, 'malformed-file failure must name gen-tools');
    writeFileSync(outPath, original);
    const restored = runCheck();
    assert.equal(restored.status, 0, restored.stderr);
    assertRealUntouched();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC4: duty intro is derived from verdicts — planned/not-yet-proven while unproven, never present-tense working', () => {
  const presentTense =
    'turns a request into the right command, reads checker errors, picks a repair strategy, and escalates only when needed';
  const unproven = dutyIntroText(resolveDuties(null));
  assert.match(unproven, /is planned to turn a request into the right command, read checker errors/);
  assert.ok(
    unproven.includes('Each duty is shown as not yet proven until its gate verdict lands.'),
    'unproven intro must carry the single derived verdict sentence',
  );
  assert.ok(!unproven.includes(presentTense), 'unproven duties must not be described as working');
  assert.ok(!unproven.includes('Experimental until its spike passes'), 'stale hard-coded claim must be gone');
  const allProven = dutyIntroText(
    resolveDuties(
      JSON.stringify({
        schemaVersion: 1,
        duties: Object.fromEntries(DUTY_CATALOG.map((d) => [d.id, { label: 'stable', evidence: 'docs/gates/fixture.md' }])),
      }),
    ),
  );
  assert.ok(allProven.includes(presentTense), 'all-proven intro derives the present-tense description');
});

test('AC4: built pages do not describe unproven duties as working while the gate file is absent', { skip }, () => {
  const gatePath = join(repoRoot, 'docs/gates/E04-duty-verdicts.json');
  if (existsSync(gatePath)) return; // intro derivation covered by the unit test above
  const presentTense =
    'turns a request into the right command, reads checker errors, picks a repair strategy, and escalates only when needed';
  assert.ok(
    pageText.includes('is planned to turn a request into the right command, read checker errors'),
    'jeeves-mcp page must describe unproven duties as planned',
  );
  assert.ok(
    pageText.includes('Each duty is shown as not yet proven until its gate verdict lands.'),
    'jeeves-mcp page must carry the derived verdict sentence',
  );
  assert.ok(!pageText.includes(presentTense), 'jeeves-mcp page describes unproven duties as working');
  assert.ok(!pageText.includes('Experimental until its spike passes'), 'stale claim rendered on jeeves-mcp page');
  const homePath = join(dist, 'index.html');
  if (existsSync(homePath)) {
    const homeText = textOf(read(homePath));
    assert.ok(homeText.includes('is planned to turn a request into the right command'), 'home Jeeves section must use the derived intro');
    assert.ok(!homeText.includes(presentTense), 'home page describes unproven duties as working');
    assert.ok(!homeText.includes('Experimental until its spike passes'), 'stale claim rendered on home page');
  }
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

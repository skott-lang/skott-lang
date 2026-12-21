// E06-S02 AC2 golden test, driven through real Shiki (grammar + site theme)
// instead of RegExp-matching the tmLanguage patterns: samples are tokenized
// by Shiki and the asserted colours are the theme resolutions of the scopes
// the grammar assigns. (Shiki's public token API exposes colours, not scope
// stacks; colours here are var(--color-syn-*) values produced by syn-theme's
// scope selectors, so a token's colour proves its scope class.)
//
// Keyword expectations are derived from the transpiler parser/lexer sources
// at test time (never a hand list): every keyword the parser accepts must be
// keyword-scoped by the grammar, and every word the grammar scopes as a
// keyword must be accepted by the parser. Coverage rows are read from
// docs/grammar-coverage.md at runtime (E02-S04/S06 add rows later).
// Contrast backings are computed from the glass fill tokens in
// site/src/styles/global.css (single source; design-spec §9 compositing over
// #FFFFFF, which is --color-focus there) — no hex literals for backings here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHighlighter } from 'shiki';
import { synTheme } from '../src/lib/syn-theme.mjs';

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteRoot, '..');
const read = (p) => readFileSync(join(repoRoot, p), 'utf8');

const grammar = JSON.parse(read('packages/transpiler/grammar/skott.tmLanguage.json'));
const globalCss = read('site/src/styles/global.css');
const parserSrc = read('packages/transpiler/src/parser.ts');
const lexerSrc = read('packages/transpiler/src/lexer.ts');

const hl = await createHighlighter({ themes: [synTheme], langs: ['plaintext'] });
await hl.loadLanguage(grammar);

function tokensOf(sample) {
  const lines = hl.codeToTokensBase(sample, { lang: 'skott', theme: 'skott-syn' });
  return lines.flat().map((t) => ({ text: t.content.trim(), color: t.color }));
}
function tokenFor(sample, needle) {
  return tokensOf(sample).find((t) => t.text === needle);
}
const KEYWORD_COLORS = ['var(--color-syn-kw)', 'var(--color-syn-contract)', 'var(--color-syn-punct)'];
function assertKeywordScoped(sample, needle) {
  const tok = tokenFor(sample, needle);
  assert.ok(tok, `Shiki produced no token ${JSON.stringify(needle)} for sample ${JSON.stringify(sample)}`);
  assert.ok(
    KEYWORD_COLORS.includes(tok.color),
    `${JSON.stringify(needle)} in ${JSON.stringify(sample)} tokenized as ${tok.color}, expected a keyword colour (${KEYWORD_COLORS.join('/')})`,
  );
}

// --- derive parser keywords from the parser/lexer sources -----------------
const kindLine = lexerSrc.match(/t:\s*("[a-z]+"\s*(?:\|\s*"[a-z]+"\s*)*)/);
assert.ok(kindLine, 'lexer token-kind union not found');
const TOKEN_KINDS = new Set([...kindLine[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]));
const INTERNAL = new Set(['owned', 'amp', 'none']);
// AST node kinds (`k: "ident"`) are compared with === too — not keywords.
const AST_KINDS = new Set([...parserSrc.matchAll(/k:\s*"([a-z]+)"/g)].map((m) => m[1]));
// `typeof rec.line === "number"` compares a JS typeof result, not a Skott
// token value — strip typeof comparisons before scanning === literals so
// JS type names never enter the keyword set. Census: `rg 'typeof.*==='`
// over parser.ts hits only those two lines for a string comparison.
const parserSrcKw = parserSrc.replace(
  /typeof\s+[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*===\s*"[a-z]+"/g,
  'typeof x !== ""',
);
const parserKw = new Set();
for (const m of parserSrcKw.matchAll(/(?:isKw|eatKw)\("([a-z]+)"\)/g)) parserKw.add(m[1]);
for (const m of parserSrcKw.matchAll(/===\s*"([a-z]+)"/g)) {
  if (!TOKEN_KINDS.has(m[1]) && !AST_KINDS.has(m[1]) && !INTERNAL.has(m[1])) parserKw.add(m[1]);
}
// `old` is read by the emitter (ensures callee), not parser isKw checks.
parserKw.add('old');

// Grammar word keywords: \b(a|b|c)\b alternation members of keyword.* patterns.
const grammarKw = new Set();
for (const p of grammar.patterns) {
  if (!p.name.startsWith('keyword.')) continue;
  const group = p.match.match(/\(([^()]*)\)/);
  if (!group) continue;
  for (const alt of group[1].split('|')) {
    if (/^[a-z]+$/.test(alt)) grammarKw.add(alt);
  }
}

test('grammar-shiki: grammar keyword set matches the parser keyword set (no drift either way)', () => {
  const notInParser = [...grammarKw].filter((w) => !parserKw.has(w));
  assert.deepEqual(notInParser, [], `grammar scopes keywords the parser does not accept: ${notInParser.join(', ')}`);
  const notInGrammar = [...parserKw].filter((w) => !grammarKw.has(w) && w !== 'true' && w !== 'false');
  assert.deepEqual(notInGrammar, [], `parser accepts keywords the grammar does not scope: ${notInGrammar.join(', ')}`);
});

test('grammar-shiki: every parser keyword tokenizes to a keyword colour (incl. async)', () => {
  for (const kw of parserKw) {
    if (kw === 'true' || kw === 'false') {
      const tok = tokenFor(`let x = ${kw};`, kw);
      assert.ok(tok && tok.color === 'var(--color-syn-num)', `${kw} should tokenize as constant.language (syn-num), got ${tok?.color}`);
      continue;
    }
    assertKeywordScoped(`${kw} zz`, kw);
  }
  // The cap finding, pinned: `async fn` is a real parser modifier form.
  const asyncTok = tokenFor('async fn fetchIt() {}', 'async');
  assert.equal(asyncTok?.color, 'var(--color-syn-kw)');
});

test('grammar-shiki: AC2 keywords record/switch/requires/ensures/in/ref keep their scope colours', () => {
  const expected = {
    record: 'var(--color-syn-kw)',
    switch: 'var(--color-syn-kw)',
    requires: 'var(--color-syn-contract)',
    ensures: 'var(--color-syn-contract)',
    in: 'var(--color-syn-punct)', // keyword.operator.borrow -> theme keyword.operator
    ref: 'var(--color-syn-punct)',
  };
  for (const [kw, color] of Object.entries(expected)) {
    const tok = tokenFor(`x ${kw} y`, kw);
    assert.equal(tok?.color, color, `${kw} colour`);
  }
});

test('grammar-shiki: typeof comparisons in parser sources do not enter the keyword set', () => {
  assert.ok(!parserKw.has('number'), 'typeof rec.line === "number" leaked into parser keywords');
});

test('grammar-shiki: rt escape hatch scopes rt as a keyword and its body as raw embedded text', () => {
  const sample = 'rt { fn f() { g() } }\nlet x = 1;';
  const rtTok = tokenFor(sample, 'rt');
  assert.equal(rtTok?.color, 'var(--color-syn-kw)', 'rt should tokenize as a keyword');
  // Body is raw Rattle, not Skott: words inside (even Skott keywords like
  // `fn`) carry the embedded/raw colour, never keyword or function colours.
  // The body may arrive as one chunk, so match tokens containing the word.
  for (const w of ['fn', 'f', 'g']) {
    const tok = tokensOf(sample).find((t) => t.text.split(/[^A-Za-z]+/).includes(w));
    assert.ok(tok, `no token containing ${JSON.stringify(w)} inside rt{}`);
    assert.equal(tok.color, 'var(--color-syn-str)', `${w} inside rt{} should be raw embedded text, got ${tok.color}`);
  }
  // Nested braces are consumed by the block: code after it highlights again.
  assert.equal(tokenFor(sample, 'let')?.color, 'var(--color-syn-kw)', 'let after rt{} should be a keyword again');
});

// --- coverage golden rows through Shiki -----------------------------------
// Lowered rows whose Syntax cell names no grammar keyword (pure machinery
// productions) carry an explicit sample instead; a future lowered row with
// neither a keyword in its Syntax cell nor an entry here fails this test.
const FALLBACK_SAMPLES = {
  parseFile: { sample: 'fn main() {}', needle: 'fn' },
  parseItemList: { sample: 'mod m { fn f() {} }', needle: 'mod' },
  parseBlock: { sample: '{ let x = 1; }', needle: 'let' },
  parseExpr: { sample: 'let y = x + 1;', needle: 'let' },
  parseAssign: { sample: 'x := 1;', needle: ':=' },
  parseRange: { sample: 'let r = lo..hi;', needle: 'let' },
  parsePostfix: { sample: 'fn f() { x.method(args); }', needle: 'fn' },
  tryParseClosureParen: { sample: 'let g = (a, b) => a;', needle: '=>' },
  parsePattern: { sample: 'let ref pat = v;', needle: 'ref' },
  parseSource: { sample: 'fn main() {}', needle: 'fn' },
  parseTypeArg: { sample: 'fn f(a: u32) {}', needle: 'fn' },
};

test('grammar-shiki: every lowered coverage row has a sample whose keyword Shiki scopes as a keyword', () => {
  const coverage = read('docs/grammar-coverage.md');
  const lowered = [];
  for (const line of coverage.split('\n')) {
    const m = line.match(/^\| `([^`]+)` \| (\w+) \| `([^`]*)` \|/);
    if (m && m[2] === 'lowered') lowered.push({ name: m[1], syntax: m[3] });
  }
  assert.ok(lowered.length > 0, 'no lowered rows parsed from grammar-coverage.md');
  for (const row of lowered) {
    const candidates = row.syntax.split(/[^a-z]+/).filter((t) => grammarKw.has(t));
    const fallback = candidates.length > 0 ? undefined : FALLBACK_SAMPLES[row.name];
    const sample = candidates.length > 0 ? candidates.join(' ') : fallback?.sample;
    assert.ok(sample, `${row.name}: lowered row has no keyword in its Syntax cell and no FALLBACK_SAMPLES entry`);
    for (const needle of candidates.length > 0 ? candidates : [fallback.needle]) {
      assertKeywordScoped(sample, needle);
    }
  }
});

// --- colours + contrast, backings derived from global.css ------------------
function synHex(token) {
  const m = globalCss.match(new RegExp(`--color-${token}:\\s*(#[0-9A-Fa-f]{6})`));
  assert.ok(m, `global.css missing --color-${token}`);
  return m[1];
}
function luminance([r, g, b]) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
function contrast(fg, bg) {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
function hexRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function glassUtilityAlpha(name) {
  const block = globalCss.match(new RegExp(`@utility ${name} \\{([^}]*)\\}`));
  assert.ok(block, `global.css missing @utility ${name}`);
  const m = block[1].match(/rgb\((\d+) (\d+) (\d+) \/ min\(\.94, max\(calc\(([\d.]+) \+ var\(--glass-boost\)\)/);
  assert.ok(m, `${name} fill not in the expected token form`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
}
function composite(fg, alpha, bg) {
  return fg.map((c, i) => c * alpha + bg[i] * (1 - alpha));
}

test('grammar-shiki: >=5 distinct syn colours from real tokens, each >=4.5:1 on derived code backings', () => {
  const richSample =
    'record Account { Cents: u64 } // bank\nmut fn Deposit(amount: u64): i32 requires amount > 0; ensures label: old(Cents) + amount; { let s = "bank"; switch amount { 1 => 2 } }';
  const colors = new Set(tokensOf(richSample).map((t) => t.color).filter((c) => c.startsWith('var(--color-syn-') && c !== 'var(--color-syn-default)'));
  const hexes = new Map([...colors].map((c) => {
    const token = c.slice('var(--color-'.length, -1);
    return [token, synHex(token)];
  }));
  assert.ok(new Set(hexes.values()).size >= 5, `only ${new Set(hexes.values()).size} distinct syn colours in Shiki tokens`);

  // Backings (design-spec §9): tier fill composited over #FFFFFF.
  const white = hexRgb(synHex('focus')); // --color-focus is #FFFFFF in global.css
  const codeFill = glassUtilityAlpha('glass-code');
  const codeBacking = composite(codeFill.rgb, codeFill.alpha, white);
  const panelFill = glassUtilityAlpha('glass-panel');
  const panelBacking = composite(panelFill.rgb, panelFill.alpha, white);
  const nested = globalCss.match(/--color-code-nested:\s*rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/);
  assert.ok(nested, 'global.css missing --color-code-nested');
  const nestedBacking = composite([Number(nested[1]), Number(nested[2]), Number(nested[3])], Number(nested[4]), panelBacking);

  for (const [token, hex] of hexes) {
    for (const [label, backing] of [['code', codeBacking], ['nested', nestedBacking]]) {
      const ratio = contrast(hexRgb(hex), backing);
      assert.ok(ratio >= 4.5, `${token} ${hex} on derived ${label} backing: ${ratio.toFixed(2)}:1 < 4.5:1`);
    }
  }
});

// E06-S02 AC2 golden test: every `lowered` row of docs/grammar-coverage.md
// (read at test time, never a frozen copy — E02-S04/S06 add rows later) has a
// sample whose highlighted scope for its keyword is a `keyword.*` scope from
// packages/transpiler/grammar/skott.tmLanguage.json — the same grammar file
// Shiki loads. Also proves the syntax colours: >=5 distinct --syn-* hex
// values, each >=4.5:1 against the solid-equivalent frosted code backing
// (design-spec §9: glass-code rgb(5 7 11 / .88) over #FFFFFF = #232528, and
// the nested-code backing #202226).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./originals.ts";

const grammar = JSON.parse(
  readFileSync(join(repoRoot, "packages", "transpiler", "grammar", "skott.tmLanguage.json"), "utf8"),
) as { patterns: { name: string; match: string }[] };

const coverage = readFileSync(join(repoRoot, "docs", "grammar-coverage.md"), "utf8");
const globalCss = readFileSync(join(repoRoot, "site", "src", "styles", "global.css"), "utf8");
const synThemeSrc = readFileSync(join(repoRoot, "site", "src", "lib", "syn-theme.mjs"), "utf8");

interface Row { name: string; status: string; syntax: string }
function coverageRows(): Row[] {
  const rows: Row[] = [];
  for (const line of coverage.split("\n")) {
    const m = line.match(/^\| `([^`]+)` \| (\w+) \| `([^`]*)` \|/);
    if (m) rows.push({ name: m[1]!, status: m[2]!, syntax: m[3]! });
  }
  return rows;
}

// Keyword tokens the grammar scopes as keyword.* (alternation members).
const KEYWORD_TOKENS = new Set<string>();
const keywordPatterns: { name: string; re: RegExp }[] = [];
for (const p of grammar.patterns) {
  if (!p.name.startsWith("keyword.")) continue;
  keywordPatterns.push({ name: p.name, re: new RegExp(p.match) });
  for (const rawAlt of p.match.split("|")) {
    const tok = rawAlt.replace(/\\b/g, "").replace(/[^a-z]/g, "");
    if (/^[a-z]+$/.test(tok)) KEYWORD_TOKENS.add(tok);
  }
}
assert.ok(KEYWORD_TOKENS.size >= 20, `grammar keyword set too small: ${[...KEYWORD_TOKENS].join(",")}`);

// Lowered rows whose Syntax cell names no grammar keyword (pure machinery
// productions) carry an explicit sample instead; a future lowered row with
// neither a keyword in its Syntax cell nor an entry here fails this test.
const FALLBACK_SAMPLES: Record<string, { sample: string; needle: string }> = {
  parseFile: { sample: "fn main() {}", needle: "fn" },
  parseItemList: { sample: "mod m { fn f() {} }", needle: "mod" },
  parseBlock: { sample: "{ let x = 1; }", needle: "let" },
  parseExpr: { sample: "let y = x + 1;", needle: "let" },
  parseAssign: { sample: "x := 1;", needle: ":=" },
  parseRange: { sample: "let r = lo..hi;", needle: "let" },
  parsePostfix: { sample: "fn f() { x.method(args); }", needle: "fn" },
  tryParseClosureParen: { sample: "let g = (a, b) => a;", needle: "=>" },
  parsePattern: { sample: "let ref pat = v;", needle: "ref" },
  parseSource: { sample: "fn main() {}", needle: "fn" },
  parseTypeArg: { sample: "fn f(a: u32) {}", needle: "fn" },
};

function hasKeywordScope(sample: string, token: string): boolean {
  const word = /^[a-z]+$/.test(token);
  const present = word ? new RegExp(`\\b${token}\\b`).test(sample) : sample.includes(token);
  if (!present) return false;
  return keywordPatterns.some((p) =>
    [...sample.matchAll(new RegExp(p.re.source, "g"))].some((m) =>
      word ? new RegExp(`\\b${token}\\b`).test(m[0]) : m[0] === token,
    ),
  );
}

test("grammar-highlight: every lowered coverage row has a sample carrying its keyword scope", () => {
  const lowered = coverageRows().filter((r) => r.status === "lowered");
  assert.ok(lowered.length > 0, "no lowered rows parsed from grammar-coverage.md");
  const missingKeywordFails: string[] = [];
  for (const row of lowered) {
    const syntaxTokens = row.syntax.split(/[^a-z]+/).filter(Boolean);
    const candidates = syntaxTokens.filter((t) => KEYWORD_TOKENS.has(t));
    const fallback = candidates.length > 0 ? undefined : FALLBACK_SAMPLES[row.name];
    const sample = candidates.length > 0 ? candidates.join(" ") : fallback?.sample;
    assert.ok(
      sample,
      `${row.name}: lowered row has no keyword in its Syntax cell and no FALLBACK_SAMPLES entry`,
    );
    const needles = candidates.length > 0 ? candidates : [fallback!.needle];
    for (const needle of needles) {
      if (!hasKeywordScope(sample, needle))
        missingKeywordFails.push(`${row.name}: sample ${JSON.stringify(sample)} lacks keyword scope for "${needle}"`);
    }
  }
  assert.deepEqual(missingKeywordFails, []);
});

test("grammar-highlight: AC2 keywords record/switch/requires/ensures/in/ref are keyword-scoped", () => {
  for (const kw of ["record", "switch", "requires", "ensures", "in", "ref"]) {
    assert.ok(KEYWORD_TOKENS.has(kw), `tmLanguage has no keyword pattern for ${kw}`);
    assert.ok(hasKeywordScope(`x ${kw} y`, kw), `${kw} is not matched by a keyword.* pattern`);
  }
});

function synHex(token: string): string {
  const m = globalCss.match(new RegExp(`--color-${token}:\\s*(#[0-9A-Fa-f]{6})`));
  assert.ok(m, `global.css missing --color-${token}`);
  // The Shiki theme must actually read this token (no duplicated hex in TS).
  assert.ok(synThemeSrc.includes(`var(--color-${token})`), `syn-theme.mjs does not read --color-${token}`);
  return m[1]!;
}
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}
function contrast(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
}

// Scope prefix -> --syn-* token, mirroring syn-theme.mjs tokenColors.
const SCOPE_TOKEN: [string, string][] = [
  ["keyword.control.contract", "syn-contract"],
  ["keyword.", "syn-kw"],
  ["entity.name.type", "syn-type"],
  ["entity.name.function", "syn-fn"],
  ["string.", "syn-str"],
  ["constant.character", "syn-str"],
  ["constant.numeric", "syn-num"],
  ["constant.language", "syn-num"],
  ["comment.", "syn-comment"],
  ["punctuation.", "syn-punct"],
  ["variable.", "syn-default"],
];

test("grammar-highlight: >=5 distinct --syn-* colours, each >=4.5:1 on the solid-equivalent code backing", () => {
  const richSample =
    'record Account { Cents: u64 } // bank\nmut fn Deposit(amount: u64): i32 requires amount > 0; ensures label: old(Cents) + amount; { let s = "bank"; switch amount { 1 => 2 } }';
  const matchedScopes = grammar.patterns
    .filter((p) => new RegExp(p.match).test(richSample))
    .map((p) => p.name);
  const tokens = new Set<string>();
  for (const scope of matchedScopes) {
    const hit = SCOPE_TOKEN.find(([prefix]) => scope.startsWith(prefix));
    if (hit) tokens.add(hit[1]);
  }
  const hexes = new Map([...tokens].map((t) => [t, synHex(t)]));
  const distinct = new Set(hexes.values());
  assert.ok(
    distinct.size >= 5,
    `only ${distinct.size} distinct syn colours for scopes ${matchedScopes.join(", ")}`,
  );
  // Solid-equivalent frosted code backing (design-spec §9): glass-code fill
  // rgb(5 7 11 / .88) composited over #FFFFFF, and nested code over panel.
  for (const [token, hex] of hexes) {
    for (const backing of ["#232528", "#202226"]) {
      const ratio = contrast(hex, backing);
      assert.ok(ratio >= 4.5, `${token} ${hex} on ${backing}: ${ratio.toFixed(2)}:1 < 4.5:1`);
    }
  }
});

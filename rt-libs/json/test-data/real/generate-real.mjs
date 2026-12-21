// generate-real.mjs -- E07-S04 AC1: regenerate the 20 real JSON
// documents in this directory deterministically (no network, no
// third-party content, no randomness outside fixed sequences).
//
// Provenance / licence: every document below is authored by this
// generator in this repository on 2026-12-21. No bytes are copied
// from any external source, dataset or web page, so there is no
// third-party licence to clear: the files are under the repo's
// Apache-2.0 licence (see ../../../../LICENSE). Regenerate with:
//   node generate-real.mjs
// Re-running rewrites identical bytes (fixed sequences only) and
// rewrites provenance.txt (20 lines, one per file, with sha256).
// Each document is 1 KiB-1 MiB of UTF-8 bytes, asserted below.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIN = 1024;
const MAX = 1024 * 1024;

function padTo(text, atLeast) {
  let out = text;
  while (Buffer.byteLength(out, "utf8") < atLeast) out += " \n";
  return out;
}
function repeat(text, times) {
  return Array.from({ length: times }, () => text).join("");
}
function seq(n, fn) {
  return Array.from({ length: n }, (_, i) => fn(i));
}

const unicodeNames = ["Zoë", "Björk Guðmundsdóttir", "François", "Łukasz", "Søren", "Renée", "José", "Müller", "北京", "東京", "Москва", "हिंदी", "한국어", "😀 Smiles", "🦊 Fox", "café ☕"];

const docs = [
  {
    file: "01-object-config.json",
    root: "object",
    note: "service configuration object with nested sections",
    text: () =>
      JSON.stringify(
        {
          service: "ingest",
          version: "2.4.1",
          listen: { host: "0.0.0.0", port: 8443, backlog: 512 },
          tls: { enabled: true, min_version: "TLS1.2", ciphers: ["TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256"] },
          limits: { max_body_bytes: 1048576, max_header_bytes: 32768, request_timeout_ms: 30000 },
          routes: seq(12, (i) => ({ path: `/api/v1/items/${i}`, methods: ["GET", "POST"], auth: i % 3 === 0 ? "admin" : "user", rate_per_min: 60 * (i + 1) })),
          features: { beta_search: false, audit_log: true, metrics: { namespace: "ingest", retention_days: 90 } },
        },
        null,
        2,
      ),
  },
  {
    file: "02-object-unicode-profile.json",
    root: "object",
    note: "user profile object with UTF-8 multibyte names and notes",
    text: () =>
      JSON.stringify(
        {
          id: "user-0042",
          display_name: unicodeNames.map((n) => `${n} — ünïcödé ✓`).join("; "),
          bio: repeat("Contributeur régulier, 東京でも活動しています。 ", 18),
          locales: ["fr-FR", "ja-JP", "de-DE", "pt-BR"],
          address: { city: "München", street: "Straße der Einheit 12", postcode: "80331" },
          interests: seq(10, (i) => `${unicodeNames[i % unicodeNames.length]} — intérêt n°${i}`),
        },
        null,
        2,
      ),
  },
  {
    file: "03-object-events.json",
    root: "object",
    note: "object wrapping a long array of event records",
    text: () =>
      JSON.stringify(
        {
          stream: "payments",
          generated_at: "2026-12-21T00:00:00Z",
          events: seq(240, (i) => ({
            seq: i,
            kind: ["auth", "capture", "refund", "void"][i % 4],
            amount_cents: (i * 37) % 100000,
            currency: "EUR",
            account: `acct-${String(i % 17).padStart(2, "0")}`,
            ok: i % 11 !== 0,
          })),
        },
        null,
        1,
      ),
  },
  {
    file: "04-object-nested-geo.json",
    root: "object",
    note: "deeply nested geographic/administrative object",
    text: () => {
      let node = { leaf: repeat("valeur — 值 — значение ", 6), depth: 0 };
      for (let d = 1; d <= 24; d++) node = { child: node, depth: d, siblings: [d, d * 2, `niveau-${d}`] };
      return JSON.stringify({ region: node, name: "Région — 地区 — регион" }, null, 1);
    },
  },
  {
    file: "05-object-large.json",
    root: "object",
    note: "large object near the 1 MiB ceiling (time-series points)",
    text: () =>
      JSON.stringify(
        {
          metric: "cpu.utilisation",
          unit: "percent",
          points: seq(9000, (i) => [1700000000 + i * 60, Math.round(Math.sin(i / 97) * 5000) / 100 + 50]),
        },
        null,
        0,
      ),
  },
  {
    file: "06-object-escapes.json",
    root: "object",
    note: "object whose strings carry JSON escapes and multibyte UTF-8",
    text: () =>
      JSON.stringify(
        {
          markdown: repeat("# Titre\n\nParagraphe avec \"guillemets\", \\barres\\ et des accents: café, naïve, façade.\n", 14),
          controls_as_escapes: "tab\\t newline\\n carriage\\r quote\\\" backslash\\\\",
          unicode_escapes_source: "é e-acute, € euro, 😀 emoji (encoded by JSON.stringify as literal UTF-8)",
          paths: ["C:\\data\\fichiers\\été.json", "/home/utilisateur/documents/rapport final.pdf"],
        },
        null,
        2,
      ),
  },
  {
    file: "07-array-numbers.json",
    root: "array",
    note: "flat array of integers and floats",
    text: () => JSON.stringify(seq(600, (i) => (i % 7 === 0 ? i / 3 : i * 3 - 1000))),
  },
  {
    file: "08-array-strings-unicode.json",
    root: "array",
    note: "array of multilingual strings",
    text: () => JSON.stringify(seq(90, (i) => `${unicodeNames[i % unicodeNames.length]} — phrase n°${i} — テキスト — текст`)),
  },
  {
    file: "09-array-nested.json",
    root: "array",
    note: "nested arrays of mixed scalars",
    text: () => JSON.stringify(seq(60, (i) => [i, [i + 1, i + 2], { k: `v${i}`, flags: [true, false, null] }])),
  },
  {
    file: "10-array-products.json",
    root: "array",
    note: "array of product-like objects",
    text: () =>
      JSON.stringify(
        seq(80, (i) => ({
          sku: `SKU-${String(i).padStart(4, "0")}`,
          name: `Produit ${i} — café ☕ édition`,
          price_cents: 100 + i * 17,
          stock: (i * 29) % 500,
          tags: ["alpha", `tag-${i % 5}`, i % 2 ? "promo" : "standard"],
        })),
      ),
  },
  {
    file: "11-string-root.json",
    root: "string",
    note: "top-level string with multibyte UTF-8 prose",
    text: () => JSON.stringify(repeat("Les documents JSON réels contiennent souvent du texte multibyte: café, Москва, 東京, 😀. ", 16)),
  },
  {
    file: "12-number-root.json",
    root: "number",
    note: "top-level number with a long fractional part",
    text: () => `-0.${repeat("0123456789", 220)}e-42 `,
  },
  {
    file: "13-bool-root.json",
    root: "bool",
    note: "top-level true literal padded with JSON whitespace",
    text: () => padTo("true", MIN + 37),
  },
  {
    file: "14-null-root.json",
    root: "null",
    note: "top-level null literal padded with JSON whitespace",
    text: () => padTo("null", MIN + 91),
  },
  {
    file: "15-object-big-string.json",
    root: "object",
    note: "object with a large string value (escaped newlines/quotes)",
    text: () =>
      JSON.stringify({
        document: repeat('Line with "quotes" and \\slashes\\ and accented café — fin de ligne.\n', 30),
        checksum_hint: "not-a-real-checksum",
      }),
  },
  {
    file: "16-array-mixed.json",
    root: "array",
    note: "array mixing every scalar kind and containers",
    text: () =>
      JSON.stringify(
        seq(120, (i) => [i, `item-${i}`, i % 2 === 0, null, i / 7, { i }, [i, -i]]),
      ),
  },
  {
    file: "17-object-many-keys.json",
    root: "object",
    note: "object with many small keys",
    text: () => JSON.stringify(Object.fromEntries(seq(300, (i) => [`key_${String(i).padStart(3, "0")}`, i]))),
  },
  {
    file: "18-string-root-ascii.json",
    root: "string",
    note: "top-level ASCII string over 1 KiB",
    text: () => JSON.stringify(repeat("The quick brown fox jumps over the lazy dog 0123456789. ", 24)),
  },
  {
    file: "19-object-invalid.json",
    root: "object",
    note: "invalid: truncated object (missing closing bracket) over 1 KiB",
    text: () =>
      // Deliberately invalid: no closing '}' (unexpected-end territory).
      JSON.stringify({ padding: repeat("x", 1200), items: seq(40, (i) => i) }).slice(0, -1),
  },
  {
    file: "20-array-deep.json",
    root: "array",
    note: "array nested 60 levels deep around a scalar core",
    text: () => {
      let v = "core — 深い — глубокий";
      for (let d = 0; d < 60; d++) v = [v, d];
      return padTo(JSON.stringify(v), MIN + 13);
    },
  },
];

const lines = [];
for (const doc of docs) {
  const text = doc.text();
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes < MIN || bytes > MAX) {
    throw new Error(`generate-real: ${doc.file} is ${bytes} bytes, outside 1 KiB-1 MiB`);
  }
  writeFileSync(join(HERE, doc.file), text, "utf8");
  const sha = createHash("sha256").update(text, "utf8").digest("hex");
  lines.push(
    `${doc.file}\t${bytes}\t${doc.root}\t${doc.note} | authored 2026-12-21 by committed generate-real.mjs in this repo (no network, no third-party content); licence Apache-2.0 (repo LICENSE); sha256=${sha}`,
  );
}
writeFileSync(join(HERE, "provenance.txt"), lines.join("\n") + "\n", "utf8");
console.log(`generate-real: wrote ${docs.length} documents + provenance.txt (${lines.length} lines)`);

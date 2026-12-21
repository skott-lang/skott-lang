// Corpus assembler for the 20 AC1 real JSON documents in this
// directory (E07-S04 round 2). Most documents are copied VERBATIM
// from real-world sources (this repo, Apache-2.0; or a dependency
// package shipped in node_modules, licence read from that
// package's own package.json at assembly time). Only the scalar
// roots that have no real-world source at >= 1 KiB (string,
// number, bool, null) and the one invalid document (a real
// document truncated mid-way) are constructed here -- see the
// per-file provenance lines this script writes, and
// provenance.txt for the recorded result. Re-running this script
// rewrites every document and provenance.txt deterministically
// from the listed sources; a missing source fails loudly.
//
// Run from the repo root: node rt-libs/json/test-data/real/generate-real.mjs
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..", "..");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const rootKind = (buf) => {
  const head = buf.toString("utf8").trimStart().charAt(0);
  return { "{": "object", "[": "array", '"': "string", "-": "number", "t": "bool", "f": "bool", "n": "null", "0": "number", "1": "number", "2": "number", "3": "number", "4": "number", "5": "number", "6": "number", "7": "number", "8": "number", "9": "number" }[head] ?? "?";
};

// Locate <pkg>/<subpath> inside the pnpm store and read the
// licence + version from that package's own package.json.
function fromNodeModules(pkg, subpath) {
  const store = join(ROOT, "node_modules", ".pnpm");
  const hits = readdirSync(store)
    .map((d) => join(store, d, "node_modules", pkg, subpath))
    .filter((p) => existsSync(p))
    .sort();
  if (hits.length === 0) throw new Error(`source not found in node_modules store: ${pkg}/${subpath}`);
  const file = readFileSync(hits[0]);
  const pkgDir = hits[0].slice(0, hits[0].length - subpath.length - 1);
  const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const licence = manifest.license;
  if (typeof licence !== "string" || licence === "") throw new Error(`${pkg}: no licence field in its package.json`);
  return {
    bytes: file,
    source: `${manifest.name}@${manifest.version} file ${subpath} (found at node_modules/.pnpm store path; licence read from that package's own package.json)`,
    licence: `${licence} (${manifest.name}@${manifest.version})`,
  };
}

function fromRepo(rel) {
  return {
    bytes: readFileSync(join(ROOT, rel)),
    source: `this repo, path ${rel} (verbatim copy)`,
    licence: "Apache-2.0 (repo LICENSE)",
  };
}

// Digits of pi via the Machin formula with BigInt series
// arithmetic (pi = 16*arctan(1/5) - 4*arctan(1/239)) -- only
// used to build the constructed number-root scalar, whose
// provenance says so.
function piDigits(count) {
  const guard = 10;
  const scale = 10n ** BigInt(count + guard);
  const arctanInv = (x) => {
    const x2 = x * x;
    let sum = 0n;
    let term = scale / x;
    let k = 0n;
    let sign = 1n;
    while (term > 0n) {
      sum += (sign * term) / (2n * k + 1n);
      term /= x2;
      k += 1n;
      sign = -sign;
    }
    return sum;
  };
  const pi = 16n * arctanInv(5n) - 4n * arctanInv(239n);
  const digits = (pi / 10n ** BigInt(guard)).toString();
  // digits[0] is the integer part (3); return the fraction.
  return digits.slice(1, 1 + count);
}

function constructedScalars() {
  // String root: the repo's own Apache-2.0 licence text as a JSON
  // string document (real text, constructed as a scalar root).
  const licenceText = readFileSync(join(ROOT, "LICENSE"), "utf8");
  // Number root: 3. followed by 2000 pi digits (constructed scalar).
  const pi = piDigits(2000);
  const numberText = `3.${pi}`;
  // Bool/null roots: a bare true/null token has no extensible
  // form; JSON whitespace is the only syntactic way to reach
  // 1 KiB. Provenance states this honestly.
  return {
    string: Buffer.from(JSON.stringify(licenceText), "utf8"),
    number: Buffer.from(numberText, "utf8"),
    bool: Buffer.from("true" + " ".repeat(1025 - "true".length - 1) + "\n", "utf8"),
    null: Buffer.from("null" + " ".repeat(1025 - "null".length - 1) + "\n", "utf8"),
  };
}

const scalars = constructedScalars();
const toolsData = fromRepo("site/src/data/generated/tools.json");
// Invalid document: a real document truncated mid-way (first
// 4096 bytes of the tools data), so it is invalid by truncation.
const truncated = toolsData.bytes.subarray(0, 4096);

const ENTRIES = [
  ["01-object-cli-package.json", "packages/cli/package.json verbatim", fromRepo],
  ["02-object-job-schema.json", "job schema verbatim", fromRepo],
  ["03-object-bench-manifest.json", "bench manifest verbatim", fromRepo],
  ["04-object-pins.json", "packaging pins verbatim", fromRepo],
  ["05-object-tm-language.json", "TextMate grammar verbatim", fromRepo],
  ["06-object-remote-event-schema.json", "remote-event schema verbatim", fromRepo],
  ["07-object-tools-data.json", "generated site tools data verbatim", fromRepo],
  ["08-object-typescript-package.json", "typescript package.json verbatim", fromNodeModules],
  ["09-object-vite-package.json", "vite package.json verbatim", fromNodeModules],
  ["10-object-prettier-package.json", "prettier package.json verbatim", fromNodeModules],
  ["11-object-css-tree-patch.json", "css-tree data patch verbatim (UTF-8 multibyte)", fromNodeModules],
  ["12-object-mdn-l10n-css.json", "mdn-data l10n css verbatim (UTF-8 multibyte)", fromNodeModules],
  ["13-array-mcp-tools-snapshot.json", "mcp tools snapshot verbatim", fromRepo],
  ["14-array-iconv-cp949.json", "iconv-lite cp949 table verbatim", fromNodeModules],
  ["15-array-iconv-gbk-added.json", "iconv-lite gbk-added table verbatim", fromNodeModules],
  ["16-string-root.json", "constructed: scalar root, no real-world source at this size -- repo LICENSE text as a JSON string document", () => ({ bytes: scalars.string, source: "constructed from this repo's LICENSE file (verbatim text, JSON-string-encoded)", licence: "Apache-2.0 (repo LICENSE text)" })],
  ["17-number-root.json", "constructed: scalar root, no real-world source at this size -- pi digits as a JSON number document", () => ({ bytes: scalars.number, source: "constructed (pi digits computed by this script)", licence: "no third-party content; digits of pi" })],
  ["18-bool-root.json", "constructed: scalar root, no real-world source at this size -- bare true token, JSON-whitespace padded (the only syntactic padding a bool token admits)", () => ({ bytes: scalars.bool, source: "constructed by this script", licence: "no third-party content" })],
  ["19-null-root.json", "constructed: scalar root, no real-world source at this size -- bare null token, JSON-whitespace padded (the only syntactic padding a null token admits)", () => ({ bytes: scalars.null, source: "constructed by this script", licence: "no third-party content" })],
  ["20-object-invalid.json", "invalid: real document truncated mid-way (first 4096 bytes of 07's source)", () => ({ bytes: Buffer.from(truncated), source: "site/src/data/generated/tools.json truncated mid-way at 4096 bytes by this script", licence: "Apache-2.0 (repo LICENSE)" })],
];

const SOURCES = {
  "01-object-cli-package.json": ["packages/cli/package.json"],
  "02-object-job-schema.json": ["packages/protocol/snapshots/job.schema.json"],
  "03-object-bench-manifest.json": ["bench/manifest.json"],
  "04-object-pins.json": ["packaging/pins.json"],
  "05-object-tm-language.json": ["packages/transpiler/grammar/skott.tmLanguage.json"],
  "06-object-remote-event-schema.json": ["packages/protocol/snapshots/remote-event.schema.json"],
  "07-object-tools-data.json": ["site/src/data/generated/tools.json"],
  "08-object-typescript-package.json": ["typescript", "package.json"],
  "09-object-vite-package.json": ["vite", "package.json"],
  "10-object-prettier-package.json": ["prettier", "package.json"],
  "11-object-css-tree-patch.json": ["css-tree", "data/patch.json"],
  "12-object-mdn-l10n-css.json": ["mdn-data", "l10n/css.json"],
  "13-array-mcp-tools-snapshot.json": ["packages/mcp/test/tools-snapshot.json"],
  "14-array-iconv-cp949.json": ["iconv-lite", "encodings/tables/cp949.json"],
  "15-array-iconv-gbk-added.json": ["iconv-lite", "encodings/tables/gbk-added.json"],
};

// Remove stale documents from the previous (synthetic) corpus so
// the directory holds exactly the 20 assembled files.
for (const f of readdirSync(HERE).filter((f) => f.endsWith(".json"))) {
  unlinkSync(join(HERE, f));
}

const lines = [];
for (const [file, desc, kind] of ENTRIES) {
  let got;
  if (SOURCES[file]) {
    const args = SOURCES[file];
    got = args.length === 1 ? fromRepo(args[0]) : fromNodeModules(args[0], args[1]);
  } else {
    got = kind();
  }
  const bytes = Buffer.isBuffer(got.bytes) ? got.bytes : Buffer.from(got.bytes);
  if (bytes.length < 1024 || bytes.length > 1024 * 1024) {
    throw new Error(`${file}: ${bytes.length} bytes outside 1 KiB-1 MiB`);
  }
  writeFileSync(join(HERE, file), bytes);
  const kindName = file.includes("invalid") ? "invalid" : rootKind(bytes);
  lines.push(
    `${file}\t${bytes.length}\t${kindName}\t${desc} | source: ${got.source}; licence: ${got.licence}; sha256=${sha256(bytes)}`,
  );
}
writeFileSync(join(HERE, "provenance.txt"), lines.join("\n") + "\n");
console.log(`wrote ${lines.length} documents + provenance.txt`);
